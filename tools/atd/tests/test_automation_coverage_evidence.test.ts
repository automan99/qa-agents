import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { approveAutomationArtifacts } from '../automation_approval.js';
import {
  automationCoverageContentHash,
  automationCoverageSummaryFromObligations,
  buildAutomationCoverage,
} from '../automation_coverage.js';
import { checkAutomationPublishGate } from '../automation_publish_gate.js';
import { readAutomationProfile } from '../automation_profile.js';
import { checkAutomationReviewGate } from '../automation_review.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { createWaiver } from '../waiver.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';

type Dict = Record<string, unknown>;

const LEDGER_KEY = 'task6-test-ledger-key';

interface DeliveryRunHandle {
  runDir: string;
}

function coveragePath(runDir: string): string {
  return join(runDir, 'artifacts', 'automation-coverage-ir.json');
}

function readCoverage(runDir: string): Dict {
  return loadJson(coveragePath(runDir));
}

function firstObligation(report: Dict): Dict {
  const obligations = Array.isArray(report['obligations'])
    ? (report['obligations'] as Dict[])
    : [];
  assert.ok(obligations.length > 0, 'fixture must contain an obligation');
  return obligations[0];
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

/** 切换 run 的义务来源声明（synthetic ↔ design_ledger）。 */
function setObligationSource(runDir: string, source: string): void {
  const path = join(runDir, 'run.json');
  const run = loadJson(path);
  run['obligation_source'] = source;
  writeJsonAtomic(path, run);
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

test('a forged waiver reference does not satisfy an unverified HIGH obligation', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', {
    verified: false,
    disposition: 'waived',
    waiver_id: 'WVR-FORGED',
  });

  assert.ok(blockersContaining(run.runDir, 'coverage_unverified').length > 0);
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
/* waiver 平面：签名、有效期、批准人                                   */
/* ------------------------------------------------------------------ */

function isoSeconds(milliseconds: number): string {
  return new Date(milliseconds).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const NOW_MS = Math.floor(Date.now() / 1000) * 1000;
const NOW = isoSeconds(NOW_MS);

function tsFromNow(days: number): string {
  return isoSeconds(NOW_MS + days * 86_400_000);
}

function waiverLedger(entries: Array<{ obligation_id: string; risk_level: string }>): Dict {
  return {
    artifact_type: 'coverage_obligation_ir',
    schema_version: '1.0',
    obligations: entries,
    summary: { total: entries.length },
  };
}

function writeWaiverLedger(
  runDir: string,
  entries: Array<{ obligation_id: string; risk_level: string }>,
): Dict {
  const ledger = waiverLedger(entries);
  writeJsonAtomic(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    ledger,
  );
  return ledger;
}

function waiverRequest(overrides: Dict = {}): Dict {
  return {
    waiver_id: 'WVR-COV-1',
    obligation_id: 'OBL-FIXTURE',
    risk_level: 'HIGH',
    reason_code: 'environment_unavailable',
    rationale: 'no stable environment',
    residual_risk: 'timeout path unverified',
    residual_risk_owner: 'owner@example.com',
    compensating_verification: [
      {
        type: 'manual_verification',
        description: 'soak test in staging',
        evidence_ref: 'EVID-1',
      },
    ],
    remediation_plan: { description: 'add env', target_date: '2027-01-01' },
    approved_by: ['alice@example.com'],
    approved_at: NOW,
    expires_at: tsFromNow(20),
    ...overrides,
  };
}

function writeWaiverArtifact(runDir: string, waivers: Dict[]): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'coverage-waiver.json'), {
    artifact_type: 'coverage_waiver',
    schema_version: '1.0',
    waivers,
  });
}

async function withLedgerKey<T>(fn: () => Promise<T> | T): Promise<T> {
  const previous = process.env['ATD_LEDGER_KEY'];
  process.env['ATD_LEDGER_KEY'] = LEDGER_KEY;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env['ATD_LEDGER_KEY'];
    else process.env['ATD_LEDGER_KEY'] = previous;
  }
}

function approveCoverage(runDir: string): void {
  const profile = readAutomationProfile(loadJson(join(runDir, 'run.json')));
  assert.ok(profile !== null);
  const approval = approveAutomationArtifacts({
    runDir,
    profile,
    phases: 'post-review',
  });
  assert.deepEqual(approval.blockers, []);
}

test('a legitimate signed waiver satisfies an unverified HIGH obligation end-to-end', async (t) => {
  await withLedgerKey(async () => {
    const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
    const obligationId = String(firstObligation(readCoverage(run.runDir))['obligation_id']);
    const ledger = writeWaiverLedger(run.runDir, [
      { obligation_id: obligationId, risk_level: 'HIGH' },
    ]);
    const waiver = createWaiver(
      waiverRequest({ obligation_id: obligationId, risk_level: 'HIGH' }),
      ledger,
      { key: LEDGER_KEY, now: NOW },
    );
    writeWaiverArtifact(run.runDir, [waiver]);

    // 生产构建路径自动传播验签后的豁免；无需手改 coverage IR。
    buildAutomationCoverage({ runDir: run.runDir });
    const rebuilt = firstObligation(readCoverage(run.runDir));
    assert.equal(rebuilt['disposition'], 'waived');
    assert.ok(rebuilt['waiver'], 'verified waiver must be propagated');
    approveCoverage(run.runDir);

    const result = checkAutomationPublishGate({ runDir: run.runDir });
    assert.equal(result.status, 'pass', result.blockers.join('; '));
  });
});

test('an expired waiver is rejected', async (t) => {
  await withLedgerKey(async () => {
    const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
    const obligationId = String(firstObligation(readCoverage(run.runDir))['obligation_id']);
    const ledger = writeWaiverLedger(run.runDir, [
      { obligation_id: obligationId, risk_level: 'HIGH' },
    ]);
    const past = isoSeconds(NOW_MS - 40 * 86_400_000);
    const expired = createWaiver(
      waiverRequest({
        obligation_id: obligationId,
        approved_at: past,
        expires_at: isoSeconds(NOW_MS - 20 * 86_400_000),
      }),
      ledger,
      { key: LEDGER_KEY, now: past },
    );
    writeWaiverArtifact(run.runDir, [expired]);
    setObligation(run, 'HIGH', {
      verified: false,
      disposition: 'waived',
      waiver: expired,
    });

    assert.ok(blockersContaining(run.runDir, 'coverage_unverified').length > 0);
  });
});

test('a waiver without expires_at is rejected', async (t) => {
  await withLedgerKey(async () => {
    const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
    const obligationId = String(firstObligation(readCoverage(run.runDir))['obligation_id']);
    const ledger = writeWaiverLedger(run.runDir, [
      { obligation_id: obligationId, risk_level: 'HIGH' },
    ]);
    const waiver = createWaiver(
      waiverRequest({ obligation_id: obligationId }),
      ledger,
      { key: LEDGER_KEY, now: NOW },
    );
    delete waiver['expires_at'];
    writeWaiverArtifact(run.runDir, [waiver]);
    setObligation(run, 'HIGH', {
      verified: false,
      disposition: 'waived',
      waiver,
    });

    assert.ok(blockersContaining(run.runDir, 'coverage_unverified').length > 0);
  });
});

test('CRITICAL waiver requires two distinct trimmed approvers', async (t) => {
  await withLedgerKey(async () => {
    const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
    const obligationId = String(firstObligation(readCoverage(run.runDir))['obligation_id']);
    const ledger = writeWaiverLedger(run.runDir, [
      { obligation_id: obligationId, risk_level: 'CRITICAL' },
    ]);
    // 未 trim 时集合大小为 2，trim 后只有 alice 一人；必须阻断。
    const waiver = createWaiver(
      waiverRequest({
        obligation_id: obligationId,
        risk_level: 'CRITICAL',
        approved_by: ['alice@example.com', ' alice@example.com '],
        expires_at: tsFromNow(10),
      }),
      ledger,
      { key: LEDGER_KEY, now: NOW },
    );
    writeWaiverArtifact(run.runDir, [waiver]);
    setObligation(run, 'CRITICAL', {
      verified: false,
      disposition: 'waived',
      waiver,
    });

    assert.ok(blockersContaining(run.runDir, 'coverage_unverified').length > 0);
  });
});

/* ------------------------------------------------------------------ */
/* summary / content_hash / source_refs / 义务集合                    */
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

test('downgrading an obligation risk against the design ledger blocks', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const obligationId = String(firstObligation(readCoverage(run.runDir))['obligation_id']);
  // 先按“已降级并重封”的文件改写 coverage，再声明设计台账为 HIGH。
  setObligation(run, 'MEDIUM', { verified: false, disposition: 'pending' });
  writeWaiverLedger(run.runDir, [
    { obligation_id: obligationId, risk_level: 'HIGH' },
  ]);

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.includes(`coverage_obligation_risk_mismatch: ${obligationId}`),
    result.blockers.join('; '),
  );
});

test('removing an obligation from coverage against the design ledger blocks', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const obligation = firstObligation(readCoverage(run.runDir));
  const obligationId = String(obligation['obligation_id']);
  const riskLevel = String(obligation['risk_level']);
  writeWaiverLedger(run.runDir, [
    { obligation_id: obligationId, risk_level: riskLevel },
    { obligation_id: 'OBL-DROPPED', risk_level: 'HIGH' },
  ]);

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.includes('coverage_obligation_missing: OBL-DROPPED'),
    result.blockers.join('; '),
  );
});

test('deleting the design ledger cannot bypass a downgraded obligation', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  // 模拟真实设计运行：由设计台账支撑，而非 synthetic 模式。
  setObligationSource(run.runDir, 'design_ledger');
  const obligation = setObligation(run, 'HIGH', { verified: true });
  const obligationId = String(obligation['obligation_id']);
  writeWaiverLedger(run.runDir, [
    { obligation_id: obligationId, risk_level: 'HIGH' },
  ]);

  const valid = checkAutomationPublishGate({ runDir: run.runDir });
  assert.equal(valid.status, 'pass', valid.blockers.join('; '));

  // 攻击：把 HIGH 降级为 MEDIUM 并重算 summary/hash，再删除设计台账。
  // 旧逻辑只看 coverage 自己报告的 HIGH，因此会漏掉这条路径。
  setObligation(run, 'MEDIUM', { verified: true });
  await rm(join(run.runDir, 'artifacts', 'coverage-obligation-ir.json'));

  const blocked = checkAutomationPublishGate({ runDir: run.runDir });
  assert.equal(blocked.status, 'fail');
  assert.ok(
    blocked.blockers.includes('coverage_obligation_ledger_missing'),
    blocked.blockers.join('; '),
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

test('missing manifest or execution report is not silently skipped', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  await rm(join(run.runDir, 'artifacts', 'code-manifest.json'));
  await rm(join(run.runDir, 'artifacts', 'execution-report-ir.json'));

  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(result.blockers.includes('coverage_manifest_missing'));
  assert.ok(result.blockers.includes('coverage_execution_missing'));
});

test('E-C-G5 anchors affected obligations to the ledger, not mutable case_ids', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const artifactsDir = join(run.runDir, 'artifacts');
  const caseIrPath = join(artifactsDir, 'test-case-ir.json');
  const caseIr = loadJson(caseIrPath);
  const firstCase = (caseIr['test_cases'] as Dict[])[0];
  const affectedCaseId = String(firstCase['case_id']);
  firstCase['coverage_obligation_ids'] = ['COB-ANCHOR-1'];
  writeJsonAtomic(caseIrPath, caseIr);

  // 设计台账声明了权威绑定：COB-ANCHOR-1 ↔ affectedCaseId。
  const obligationId = 'COB-ANCHOR-1';
  writeJsonAtomic(join(artifactsDir, 'coverage-obligation-ir.json'), {
    artifact_type: 'coverage_obligation_ir',
    schema_version: '1.0',
    obligations: [
      { obligation_id: obligationId, risk_level: 'HIGH', case_ids: [affectedCaseId] },
    ],
    summary: { total: 1 },
  });
  buildAutomationCoverage({ runDir: run.runDir });

  // 攻击：把 coverage 自报的 case_ids 改标到不受影响用例并重算哈希。
  const report = readCoverage(run.runDir);
  const target = firstObligation(report);
  assert.equal(target['obligation_id'], obligationId);
  target['case_ids'] = ['TC-DECOY-UNKNOWN'];
  target['verified'] = false;
  target['disposition'] = 'pending';
  rewriteCoverage(run.runDir, report);

  const result = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-C-G5',
    requiredCaseIds: [affectedCaseId],
  });
  // 权威绑定仍把义务判为受影响，不能靠改 case_ids 跳过核实。
  assert.ok(
    result.blockers.includes(`coverage_unverified: ${obligationId}`),
    result.blockers.join('; '),
  );
  // 且台账与 coverage 的用例绑定不一致必须 fail closed。
  assert.ok(
    result.blockers.includes(`coverage_case_ids_mismatch: ${obligationId}`),
    result.blockers.join('; '),
  );
});

test('run.json obligation_source alone cannot self-exempt a missing ledger', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const report = readCoverage(run.runDir);
  // 交付夹具由工具写入 synthetic_obligations 标记，因此缺台账合法。
  assert.equal(report['synthetic_obligations'], true);
  assert.equal(
    checkAutomationPublishGate({ runDir: run.runDir }).status,
    'pass',
  );

  // 普通用户只改 run.json 不够：去掉工具侧标记后，即使 run.json 仍声明
  // synthetic，也必须因缺少设计台账而阻断。
  delete report['synthetic_obligations'];
  rewriteCoverage(run.runDir, report);
  const result = checkAutomationPublishGate({ runDir: run.runDir });
  assert.ok(
    result.blockers.includes('coverage_obligation_ledger_missing'),
    result.blockers.join('; '),
  );
});

/* ------------------------------------------------------------------ */
/* E-G4 与 contract scope                                             */
/* ------------------------------------------------------------------ */
test('E-G4 does not accept a covered disposition for an unverified HIGH obligation', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', { verified: false, disposition: 'covered' });

  const result = checkAutomationReviewGate(run.runDir);
  assert.ok(
    result.blockers.some((blocker) => blocker.includes('coverage_unverified')),
    result.blockers.join('; '),
  );
});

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
