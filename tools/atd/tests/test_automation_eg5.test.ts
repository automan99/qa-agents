import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { loadJson, writeJsonAtomic } from '../common.js';
import {
  approveAutomationArtifacts,
  automationArtifactHash,
} from '../automation_approval.js';
import { readAutomationProfile } from '../automation_profile.js';
import { checkAutomationPublishGate } from '../automation_publish_gate.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';
import { runCli } from './helpers.js';

type Dict = Record<string, unknown>;

function readJson(path: string): Dict {
  return loadJson(path);
}

/** 一条 schema 合法的 open 决策；`listDecisions` 只统计能通过校验的记录。 */
function openDecision(): Dict {
  return {
    schema_version: '1.0',
    decision_id: 'DEC-TEST-1',
    run_id: 'RUN-DELIVERY',
    project_id: 'PROJ-1',
    phase: 'A9',
    agent: null,
    kind: 'confirm',
    question: '可以发布吗？',
    context: null,
    options: [{ id: 'yes', label: '可以' }],
    allow_custom: false,
    blocking: true,
    dedupe_key: null,
    source_refs: [],
    status: 'open',
    answer: null,
    answered_via: null,
    answered_by: null,
    created_at: '2026-12-05T10:00:00Z',
    answered_at: null,
    expires_at: null,
    consumed_at: null,
  };
}

test('E-G5 passes a complete assurance run', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'pytest-local',
  });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_scope, 'assurance');
  assert.equal(result.assurance_open, false);
});

test('E-G5 blocks mock evidence in assurance scope', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'mock-pytest',
  });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.ok(result.blockers.includes('mock_evidence_requires_conformance'));
});

test('E-G5 contract scope allows mock but records assurance_open', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_open, true);
});

test('E-G5 blocks review hash mismatch, unapproved artifacts, and open decisions', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const artifacts = join(run.runDir, 'artifacts');
  const reviewPath = join(artifacts, 'automation-review-report.json');

  // 1. 评审报告绑定的输入哈希被篡改。
  const review = readJson(reviewPath);
  review['input_manifest_hash'] = 'sha256:' + '0'.repeat(64);
  writeJsonAtomic(reviewPath, review);
  const mismatch = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.equal(mismatch.status, 'fail');
  assert.ok(mismatch.blockers.includes('review_input_hash_mismatch'));

  // 恢复原始哈希。
  review['input_manifest_hash'] = run.reviewHash;
  writeJsonAtomic(reviewPath, review);

  // 2. code-manifest 未批准。
  const manifestPath = join(artifacts, 'code-manifest.json');
  const manifest = readJson(manifestPath);
  manifest['status'] = 'draft';
  manifest['quality_status'] = 'pending';
  manifest['content_hash'] = automationArtifactHash('code_manifest', manifest);
  writeJsonAtomic(manifestPath, manifest);
  const unapproved = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.ok(
    unapproved.blockers.includes('artifact_not_approved: code-manifest.json'),
  );

  // 恢复批准：走生产审批命令，不直接写 approved。
  const profile = readAutomationProfile(readJson(join(run.runDir, 'run.json')));
  assert.ok(profile !== null);
  const restored = approveAutomationArtifacts({
    runDir: run.runDir,
    profile,
    phases: 'pre-review',
  });
  assert.deepEqual(restored.blockers, []);

  // 3. 存在 open decision。
  await mkdir(join(run.runDir, 'decisions'), { recursive: true });
  writeJsonAtomic(
    join(run.runDir, 'decisions', 'DEC-TEST-1.json'),
    openDecision(),
  );
  const blocked = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.ok(blocked.blockers.includes('open_decision'));
});

/* ------------------------------------------------------------------ */
/* 回归：scope 降级与 requiredCaseIds 收窄                             */
/* ------------------------------------------------------------------ */

function parseCliOutput(result: { stdout: string }): Dict {
  return JSON.parse(result.stdout) as Dict;
}

/** 清空最新执行结果，模拟“计划用例没有结果”。 */
function clearExecutionResults(runDir: string): void {
  const path = join(runDir, 'artifacts', 'execution-report-ir.json');
  const report = readJson(path);
  const runs = Array.isArray(report['runs']) ? report['runs'] : [];
  for (const run of runs) {
    if (run !== null && typeof run === 'object') {
      (run as Dict)['results'] = [];
    }
  }
  writeJsonAtomic(path, report);
}

/** 追加一条计划用例（不生成结果），用于验证“其他计划用例仍需结果”。 */
function addSecondPlanItem(runDir: string, caseId: string): void {
  const path = join(runDir, 'artifacts', 'automation-plan-ir.json');
  const plan = readJson(path);
  const items = Array.isArray(plan['items']) ? (plan['items'] as Dict[]) : [];
  const template = items[0] ?? {};
  items.push({
    ...template,
    case_id: caseId,
    code_artifact: `tests/order/test_${caseId.toLowerCase()}.py`,
  });
  plan['items'] = items;
  writeJsonAtomic(path, plan);
}

function setAutomationScope(runDir: string, scope: string): void {
  const path = join(runDir, 'run.json');
  const run = readJson(path);
  const capability = run['capability_profile'] as Dict;
  const automation = capability['automation'] as Dict;
  automation['scope'] = scope;
  writeJsonAtomic(path, run);
}

/** 模拟未声明 assurance_scope 的旧 run。 */
function deleteAssuranceScope(runDir: string): void {
  const path = join(runDir, 'run.json');
  const run = readJson(path);
  delete run['assurance_scope'];
  writeJsonAtomic(path, run);
}

test('run.json assurance cannot be downgraded by --assurance-scope contract', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'mock-pytest',
  });
  const cli = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    run.runDir,
    '--assurance-scope',
    'contract',
    '--json',
  ]);
  assert.equal(cli.status, 1, cli.stderr);
  const output = parseCliOutput(cli);
  assert.equal(output['assurance_scope'], 'assurance');
  assert.equal(output['assurance_open'], false);
  assert.ok(
    (output['blockers'] as string[]).includes('mock_evidence_requires_conformance'),
  );
  assert.ok(
    (output['warnings'] as string[]).includes('assurance_scope_option_ignored'),
  );
});

test('missing run.json assurance_scope cannot be set to contract by option', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  deleteAssuranceScope(run.runDir);

  const cli = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    run.runDir,
    '--assurance-scope',
    'contract',
    '--json',
  ]);
  assert.equal(cli.status, 1, cli.stderr);
  const output = parseCliOutput(cli);
  assert.equal(output['assurance_scope'], 'assurance');
  assert.equal(output['assurance_open'], false);
  assert.ok(
    (output['blockers'] as string[]).includes('mock_evidence_requires_conformance'),
  );
  assert.ok(
    (output['warnings'] as string[]).includes(
      'assurance_scope_option_requires_run_declaration',
    ),
  );
});

test('E-G5 --required-case-ids "" still requires all plan cases', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  clearExecutionResults(run.runDir);

  const cli = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    run.runDir,
    '--required-case-ids',
    '',
    '--json',
  ]);
  assert.equal(cli.status, 1, cli.stderr);
  const output = parseCliOutput(cli);
  assert.ok(
    (output['blockers'] as string[]).includes('missing_result: TC-ORDER-001'),
  );
  assert.ok(
    (output['warnings'] as string[]).includes('required_case_ids_ignored'),
  );
});

test('E-G5 ignores required-case-ids and still requires other plan cases', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  addSecondPlanItem(run.runDir, 'TC-ORDER-002');

  const result = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
    requiredCaseIds: ['TC-ORDER-001'],
  });
  assert.ok(result.blockers.includes('missing_result: TC-ORDER-002'));
  assert.ok(result.warnings.includes('required_case_ids_ignored'));
});

test('E-C-G5 honors a non-empty affected subset and rejects an empty one', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  addSecondPlanItem(run.runDir, 'TC-ORDER-002');
  setAutomationScope(run.runDir, 'incremental');
  writeJsonAtomic(join(run.runDir, 'gates', 'E-C-G4.json'), { status: 'pass' });

  const subset = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-C-G5',
    requiredCaseIds: ['TC-ORDER-001'],
  });
  assert.equal(subset.status, 'pass', subset.blockers.join('; '));
  assert.equal(subset.blockers.includes('missing_result: TC-ORDER-002'), false);

  const empty = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-C-G5',
    requiredCaseIds: [],
  });
  assert.ok(empty.blockers.includes('required_case_ids_empty'));
});
