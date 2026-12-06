import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  automationArtifactHash,
  approveAutomationArtifacts,
} from '../automation_approval.js';
import { automationCoverageContentHash } from '../automation_coverage.js';
import { readAutomationProfile } from '../automation_profile.js';
import { automationReviewInputHash } from '../automation_review.js';
import { manifestContentHash } from '../code_sync.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { executionReportContentHash } from '../execution_record.js';
import { computeContentHash, transitionArtifact } from '../lifecycle.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';
import { runCli } from './helpers.js';

type Dict = Record<string, any>;

const MANIFEST = 'code-manifest.json';
const EXECUTION = 'execution-report-ir.json';
const REVIEW = 'automation-review-report.json';
const COVERAGE = 'automation-coverage-ir.json';

function artifactPath(runDir: string, name: string): string {
  return join(runDir, 'artifacts', name);
}

function profileOf(runDir: string) {
  return readAutomationProfile(loadJson(join(runDir, 'run.json')))!;
}

/** 把产物退回 draft 并用 owning 口径重算哈希（不写 approved）。 */
function resetToDraft(
  runDir: string,
  name: string,
  kind: Parameters<typeof automationArtifactHash>[0],
): void {
  const path = artifactPath(runDir, name);
  const artifact = loadJson(path) as Dict;
  artifact['status'] = 'draft';
  artifact['quality_status'] = 'pending';
  artifact['content_hash'] = automationArtifactHash(kind, artifact);
  writeJsonAtomic(path, artifact);
}

function removeGate(runDir: string, gate: string): void {
  rmSync(join(runDir, 'gates', `${gate}.json`), { force: true });
  const runPath = join(runDir, 'run.json');
  const run = loadJson(runPath) as Dict;
  if (run['gates'] !== undefined && gate in run['gates']) {
    delete run['gates'][gate];
    writeJsonAtomic(runPath, run);
  }
}

function writeGate(runDir: string, gate: string, status = 'pass'): void {
  writeJsonAtomic(join(runDir, 'gates', `${gate}.json`), { status });
}

test('pre-review approval approves manifest and execution with owning hashes', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  resetToDraft(run.runDir, MANIFEST, 'code_manifest');
  resetToDraft(run.runDir, EXECUTION, 'execution_report');

  const result = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'pre-review',
  });
  assert.deepEqual(result.blockers, []);
  assert.deepEqual([...result.approved].sort(), [MANIFEST, EXECUTION]);

  const manifest = loadJson(artifactPath(run.runDir, MANIFEST)) as Dict;
  assert.equal(manifest['status'], 'approved');
  assert.equal(manifest['quality_status'], 'passed');
  assert.equal(manifest['content_hash'], manifestContentHash(manifest));

  const execution = loadJson(artifactPath(run.runDir, EXECUTION)) as Dict;
  assert.equal(execution['status'], 'approved');
  assert.equal(
    execution['content_hash'],
    executionReportContentHash(execution),
  );

  // 审批必须同时登记 run.json 生命周期台账，且哈希使用 owning 口径；
  // 否则后续 verify-lifecycle 会报“缺少生命周期记录”。
  const runJson = loadJson(join(run.runDir, 'run.json')) as Dict;
  const ledger = runJson['artifacts'] as Dict[];
  for (const [name, hash] of [
    [MANIFEST, manifest['content_hash']],
    [EXECUTION, execution['content_hash']],
  ] as const) {
    const entry = ledger.find(
      (item) => item['path'] === `artifacts/${name}`,
    );
    assert.ok(entry, `${name} 必须登记到 run.json.artifacts`);
    assert.equal(entry['status'], 'approved');
    assert.equal(entry['content_hash'], hash);
  }
});

test('approval before review keeps the review input hash stable', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  resetToDraft(run.runDir, MANIFEST, 'code_manifest');
  resetToDraft(run.runDir, EXECUTION, 'execution_report');

  const pre = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'pre-review',
  });
  assert.deepEqual(pre.blockers, []);

  const before = automationReviewInputHash(run.runDir).hash;
  assert.ok(before);

  // 审批后用稳定的输入哈希重写评审报告。
  const reviewPath = artifactPath(run.runDir, REVIEW);
  const review = loadJson(reviewPath) as Dict;
  review['status'] = 'draft';
  review['quality_status'] = 'pending';
  review['input_manifest_hash'] = before;
  review['content_hash'] = computeContentHash(review);
  writeJsonAtomic(reviewPath, review);

  const post = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'post-review',
  });
  assert.deepEqual(post.blockers, []);
  assert.deepEqual([...post.approved].sort(), [COVERAGE, REVIEW]);

  assert.equal(automationReviewInputHash(run.runDir).hash, before);
  const approvedReview = loadJson(reviewPath) as Dict;
  assert.equal(approvedReview['status'], 'approved');
  assert.equal(approvedReview['input_manifest_hash'], before);
  assert.equal(approvedReview['content_hash'], computeContentHash(approvedReview));

  const coverage = loadJson(artifactPath(run.runDir, COVERAGE)) as Dict;
  assert.equal(coverage['status'], 'approved');
  assert.equal(
    coverage['content_hash'],
    automationCoverageContentHash(coverage),
  );
});

test('generic transition refuses automation artifacts with owning hash recipes', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });

  for (const name of [MANIFEST, EXECUTION, COVERAGE]) {
    const artifact = loadJson(artifactPath(run.runDir, name)) as Dict;
    assert.throws(
      () => transitionArtifact(artifact, 'approved', 'passed'),
      /approve-automation-artifacts/,
      `${name} must reject the generic lifecycle recipe`,
    );
  }
});

test('pre-review blocks when E-G2/E-G3 gates are not passing', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  resetToDraft(run.runDir, MANIFEST, 'code_manifest');
  resetToDraft(run.runDir, EXECUTION, 'execution_report');
  removeGate(run.runDir, 'E-G2');
  removeGate(run.runDir, 'E-G3');

  const result = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'pre-review',
  });
  assert.ok(result.blockers.includes('gate_not_pass: E-G2'), result.blockers.join('; '));
  assert.ok(result.blockers.includes('gate_not_pass: E-G3'), result.blockers.join('; '));
  assert.deepEqual(result.approved, []);

  // 有 blocker 时不得部分批准。
  const manifest = loadJson(artifactPath(run.runDir, MANIFEST)) as Dict;
  assert.equal(manifest['status'], 'draft');
});

test('a failing gate artifact overrides a stale run.json pass', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  resetToDraft(run.runDir, MANIFEST, 'code_manifest');
  resetToDraft(run.runDir, EXECUTION, 'execution_report');

  // run.json.gates 仍是夹具记录的 pass；新的门禁产物已经 fail。审批必须以
  // 带 input_hash 的门禁产物为准，不能回退到陈旧的 run.json 状态。
  writeGate(run.runDir, 'E-G2', 'fail');

  const result = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'pre-review',
  });
  assert.ok(
    result.blockers.includes('gate_not_pass: E-G2'),
    result.blockers.join('; '),
  );
  assert.deepEqual(result.approved, []);
  assert.equal(
    (loadJson(artifactPath(run.runDir, MANIFEST)) as Dict)['status'],
    'draft',
  );
});

test('post-review blocks when the review gate is not passing', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  removeGate(run.runDir, 'E-G4');

  const result = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'post-review',
  });
  assert.ok(result.blockers.includes('gate_not_pass: E-G4'), result.blockers.join('; '));
  assert.deepEqual(result.approved, []);
});

test('approval refuses an artifact whose owning hash does not match', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  resetToDraft(run.runDir, MANIFEST, 'code_manifest');
  resetToDraft(run.runDir, EXECUTION, 'execution_report');
  const manifestPath = artifactPath(run.runDir, MANIFEST);
  const manifest = loadJson(manifestPath) as Dict;
  manifest['task_id'] = 'TAMPERED-TASK';
  writeJsonAtomic(manifestPath, manifest);

  const result = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'pre-review',
  });
  assert.ok(
    result.blockers.includes(`content_hash_mismatch: ${MANIFEST}`),
    result.blockers.join('; '),
  );
  assert.equal((loadJson(manifestPath) as Dict)['status'], 'draft');
});

test('incremental profile requires E-C-G2/E-C-G3 gates', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  resetToDraft(run.runDir, MANIFEST, 'code_manifest');
  resetToDraft(run.runDir, EXECUTION, 'execution_report');
  const profile = { ...profileOf(run.runDir), scope: 'incremental' as const };

  const blocked = approveAutomationArtifacts({
    runDir: run.runDir,
    profile,
    phases: 'pre-review',
  });
  assert.ok(blocked.blockers.includes('gate_not_pass: E-C-G2'));
  assert.ok(blocked.blockers.includes('gate_not_pass: E-C-G3'));

  writeGate(run.runDir, 'E-C-G2');
  writeGate(run.runDir, 'E-C-G3');
  const ok = approveAutomationArtifacts({
    runDir: run.runDir,
    profile,
    phases: 'pre-review',
  });
  assert.deepEqual(ok.blockers, []);
});

test('approval reports automation_not_enabled for a disabled profile', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const result = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: { ...profileOf(run.runDir), enabled: false },
    phases: 'pre-review',
  });
  assert.deepEqual(result.approved, []);
  assert.ok(result.blockers.includes('automation_not_enabled'));
});

test('post-review blocks when automation coverage is missing', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  rmSync(artifactPath(run.runDir, COVERAGE), { force: true });

  const result = approveAutomationArtifacts({
    runDir: run.runDir,
    profile: profileOf(run.runDir),
    phases: 'post-review',
  });
  assert.deepEqual(result.approved, []);
  assert.ok(
    result.blockers.includes(`missing_artifact: ${COVERAGE}`),
    result.blockers.join('; '),
  );
});

test('CLI approve-automation-artifacts reports a pass status and approved files', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  resetToDraft(run.runDir, MANIFEST, 'code_manifest');
  resetToDraft(run.runDir, EXECUTION, 'execution_report');

  const cli = await runCli([
    'approve-automation-artifacts',
    '--run-dir',
    run.runDir,
    '--phase',
    'pre-review',
    '--json',
  ]);
  assert.equal(cli.status, 0, cli.stderr);
  const output = JSON.parse(cli.stdout) as Dict;
  assert.equal(output['status'], 'pass');
  assert.deepEqual([...(output['approved'] as string[])].sort(), [
    MANIFEST,
    EXECUTION,
  ]);
  assert.deepEqual(output['blockers'], []);
});
