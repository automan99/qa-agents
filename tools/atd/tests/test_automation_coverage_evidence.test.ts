import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import {
  automationCoverageContentHash,
  automationCoverageSummaryFromObligations,
} from '../automation_coverage.js';
import { checkAutomationPublishGate } from '../automation_publish_gate.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';

type Dict = Record<string, unknown>;

interface DeliveryRunHandle {
  runDir: string;
}

function coveragePath(runDir: string): string {
  return join(runDir, 'artifacts', 'automation-coverage-ir.json');
}

function readCoverage(runDir: string): Dict {
  return loadJson(coveragePath(runDir));
}

interface RewriteOptions {
  resealSummary?: boolean;
  resealHash?: boolean;
}

/** 写回 coverage；默认按明细重算 summary 与 content_hash，保持文件自洽。 */
function rewriteCoverage(
  runDir: string,
  report: Dict,
  options: RewriteOptions = {},
): void {
  const resealSummary = options.resealSummary ?? true;
  const resealHash = options.resealHash ?? true;
  if (resealSummary) {
    report['summary'] = automationCoverageSummaryFromObligations(
      Array.isArray(report['obligations']) ? (report['obligations'] as Dict[]) : [],
    );
  }
  if (resealHash) {
    report['content_hash'] = automationCoverageContentHash(report);
  }
  writeJsonAtomic(coveragePath(runDir), report);
}

/**
 * 选中第一条义务（优先已标记 HIGH/CRITICAL 的），设为指定风险层并合并字段。
 * 默认重算 summary 与 content_hash，让断言只聚焦被验证的那条规则。
 */
function setObligation(
  run: DeliveryRunHandle,
  riskLevel: string,
  patch: Dict,
  options: RewriteOptions = {},
): Dict {
  const report = readCoverage(run.runDir);
  const obligations = Array.isArray(report['obligations'])
    ? (report['obligations'] as Dict[])
    : [];
  assert.ok(obligations.length > 0, 'fixture must contain an obligation');
  const target =
    obligations.find((entry) =>
      ['HIGH', 'CRITICAL'].includes(String(entry['risk_level'])),
    ) ?? obligations[0];
  target['risk_level'] = riskLevel;
  Object.assign(target, patch);
  rewriteCoverage(run.runDir, report, options);
  return target;
}

function blockersContaining(runDir: string, needle: string): string[] {
  return checkAutomationPublishGate({ runDir }).blockers.filter((blocker) =>
    blocker.includes(needle),
  );
}

/* ------------------------------------------------------------------ */
/* 合法 waiver/manual 证据                                             */
/* ------------------------------------------------------------------ */

test('covered disposition is not accepted as waiver/manual evidence', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', { verified: false, disposition: 'covered' });

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.some((blocker) => blocker.includes('coverage_unverified')),
    result.blockers.join('; '),
  );
});

test('point_covered disposition is not accepted as waiver/manual evidence', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', { verified: false, disposition: 'point_covered' });

  assert.ok(blockersContaining(run.runDir, 'coverage_unverified').length > 0);
});

test('waived disposition without waiver evidence still blocks', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', { verified: false, disposition: 'waived' });

  assert.ok(blockersContaining(run.runDir, 'coverage_unverified').length > 0);
});

test('a legal signed waiver object satisfies an unverified HIGH obligation', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const obligation = setObligation(run, 'HIGH', {
    verified: false,
    disposition: 'waived',
    waiver: {
      waiver_id: 'WVR-COV-1',
      obligation_id: 'OBL-FIXTURE',
      risk_level: 'HIGH',
      approved_by: ['alice'],
      approved_at: '2026-12-01T00:00:00Z',
      expires_at: '2029-01-01T00:00:00Z',
      compensating_verification: [
        {
          type: 'manual_verification',
          description: 'soak test in staging',
          evidence_ref: 'EVID-1',
        },
      ],
    },
  });

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.equal(
    result.blockers.some((blocker) => blocker.includes('coverage_unverified')),
    false,
    `obligation ${String(obligation['obligation_id'])}: ${result.blockers.join('; ')}`,
  );
});

test('structured manual evidence with owner and time satisfies an unverified HIGH obligation', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', {
    verified: false,
    disposition: 'pending',
    manual_evidence: {
      owner: 'carol',
      executed_at: '2026-12-01T00:00:00Z',
      evidence_ref: 'MANUAL-RUN-1',
    },
  });

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.equal(
    result.blockers.some((blocker) => blocker.includes('coverage_unverified')),
    false,
    result.blockers.join('; '),
  );
});

test('manual evidence without owner or time still blocks', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', {
    verified: false,
    manual_evidence: { evidence_ref: 'MANUAL-RUN-1' },
  });

  assert.ok(blockersContaining(run.runDir, 'coverage_unverified').length > 0);
});

/* ------------------------------------------------------------------ */
/* summary / content_hash / source_refs 完整性                         */
/* ------------------------------------------------------------------ */

test('coverage summary must match details', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const report = readCoverage(run.runDir);
  const summary = report['summary'] as Dict;
  summary['verified'] = 0;
  // 让哈希与文件自洽，只暴露 summary 与明细不一致。
  report['content_hash'] = automationCoverageContentHash(report);
  writeJsonAtomic(coveragePath(run.runDir), report);

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.includes('coverage_summary_mismatch'),
    result.blockers.join('; '),
  );
});

test('coverage content hash must match the file', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(
    run,
    'HIGH',
    { verified: false, disposition: 'covered' },
    { resealSummary: false, resealHash: false },
  );

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.includes('coverage_content_hash_mismatch'),
    result.blockers.join('; '),
  );
});

test('coverage source_refs must be non-empty', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const report = readCoverage(run.runDir);
  report['source_refs'] = [];
  rewriteCoverage(run.runDir, report);

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.includes('coverage_source_refs_missing'),
    result.blockers.join('; '),
  );
});

test('empty obligations cannot satisfy coverage', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const report = readCoverage(run.runDir);
  report['obligations'] = [];
  rewriteCoverage(run.runDir, report);

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.includes('coverage_obligations_empty'),
    result.blockers.join('; '),
  );
});

/* ------------------------------------------------------------------ */
/* 与 execution/manifest 绑定                                          */
/* ------------------------------------------------------------------ */

test('verified obligation evidence must resolve to a passed execution result', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', {
    verified: true,
    execution_evidence: ['NO-SUCH-RUN/TC-ORDER-001'],
  });

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.some((blocker) =>
      blocker.includes('coverage_evidence_unbound'),
    ),
    result.blockers.join('; '),
  );
});

test('automated obligation code artifacts must exist in the manifest', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', {
    automated: true,
    code_artifacts: ['tests/order/test_not_in_manifest.py'],
  });

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.some((blocker) =>
      blocker.includes('coverage_manifest_unbound'),
    ),
    result.blockers.join('; '),
  );
});

/* ------------------------------------------------------------------ */
/* contract scope 语义保持不变                                        */
/* ------------------------------------------------------------------ */

test('contract scope keeps verified=false and assurance_open semantics', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  setObligation(run, 'HIGH', { verified: false, disposition: 'pending' });

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_scope, 'contract');
  assert.equal(result.assurance_open, true);
  assert.equal(
    result.blockers.some((blocker) => blocker.includes('coverage_unverified')),
    false,
  );
});
