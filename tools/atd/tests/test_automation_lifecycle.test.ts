import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { initRun } from '../init_run.js';
import { transitionArtifactInRun } from '../lifecycle.js';
import { runCli, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

const ZERO_HASH = 'sha256:' + '0'.repeat(64);

interface RunHandle {
  runDir: string;
  /** 待审批的目标产物，已推进到 review_pending。 */
  artifact: string;
  /** 自动化评审证据文件。 */
  reviewReport: string;
  targetId: string;
}

function envelope(
  artifactType: string,
  artifactId: string,
  sourceType: string,
): Dict {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-AUTO',
    task_id: 'T-AUTO',
    source_refs: [{ artifact_type: sourceType, path: 'artifacts/source.json' }],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: ZERO_HASH,
    status: 'draft',
    quality_status: 'pending',
  };
}

/** schema 合法的自动化评审报告：verdict pass、无 findings。 */
function automationReviewReport(targetId: string): Dict {
  return {
    ...envelope('automation_review_report', 'ARR-1', 'conflict_ir'),
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: ZERO_HASH,
    findings: [],
    target_artifacts: [targetId],
    checked_at: '2026-12-05T10:00:00Z',
  };
}

/** schema 合法的 confict_ir 目标产物。 */
function conflictArtifact(targetId: string): Dict {
  return {
    ...envelope('conflict_ir', targetId, 'prd'),
    conflicts: [],
  };
}

// 只写门禁文件、不写 run.json.gates，便于测试通过删除文件模拟门禁失效。
function writeGate(runDir: string, gate: string, status = 'pass'): void {
  writeFileSync(
    join(runDir, 'gates', `${gate}.json`),
    JSON.stringify({ status }),
    'utf8',
  );
}

async function makeRun(
  t: TestContext,
  options: { scope?: 'full' | 'incremental' } = {},
): Promise<RunHandle> {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# Requirements\nautomation lifecycle\n', 'utf8');

  const scope = options.scope ?? 'full';
  const runDir = initRun(dir.path, 'P-AUTO', 'RUN-1', [doc], 'first-design', {
    automation: { enabled: true, scope },
  });

  const targetId = 'CF-AUTO-1';
  const reviewReport = join(
    runDir,
    'artifacts',
    'automation-review-report.json',
  );
  writeFileSync(
    reviewReport,
    JSON.stringify(automationReviewReport(targetId)),
    'utf8',
  );

  const artifact = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifact, JSON.stringify(conflictArtifact(targetId)), 'utf8');
  transitionArtifactInRun(runDir, artifact, 'validating');
  transitionArtifactInRun(runDir, artifact, 'review_pending');

  return { runDir, artifact, reviewReport, targetId };
}

test('full automation approval requires E-G4 and publish requires E-G5', async (t) => {
  const run = await makeRun(t, { scope: 'full' });
  await writeGate(run.runDir, 'E-G4', 'pass');
  await writeGate(run.runDir, 'E-G5', 'pass');
  const artifact = join(run.runDir, 'artifacts', 'automation-review-report.json');
  assert.equal(
    transitionArtifactInRun(run.runDir, artifact, 'validating')['status'],
    'validating',
  );
  transitionArtifactInRun(run.runDir, artifact, 'review_pending');
  assert.equal(
    transitionArtifactInRun(run.runDir, artifact, 'approved', 'passed')['status'],
    'approved',
  );
  await rm(join(run.runDir, 'gates', 'E-G5.json'));
  assert.throws(
    () => transitionArtifactInRun(run.runDir, artifact, 'published'),
    /E-G5/,
  );
});

test('incremental automation uses E-C-G4 / E-C-G5', async (t) => {
  const run = await makeRun(t, { scope: 'incremental' });
  await writeGate(run.runDir, 'E-G4', 'pass'); // must NOT be enough
  assert.throws(
    () => transitionArtifactInRun(run.runDir, run.artifact, 'approved', 'passed'),
    /E-C-G4/,
  );
  await writeGate(run.runDir, 'E-C-G4', 'pass');
  assert.equal(
    transitionArtifactInRun(run.runDir, run.artifact, 'approved', 'passed')['status'],
    'approved',
  );
});

test('automation approval accepts automation-review-report, not design review-report', async (t) => {
  const run = await makeRun(t, { scope: 'full' });
  await writeGate(run.runDir, 'E-G4', 'pass');
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'review-report.json')),
    false,
  );
  assert.equal(
    transitionArtifactInRun(run.runDir, run.artifact, 'approved', 'passed')['status'],
    'approved',
  );

  // verdict=fail 的自动化评审报告必须阻断批准。
  const failing = await makeRun(t, { scope: 'full' });
  await writeGate(failing.runDir, 'E-G4', 'pass');
  const report = JSON.parse(readFileSync(failing.reviewReport, 'utf8')) as Dict;
  report['verdict'] = 'fail';
  writeFileSync(failing.reviewReport, JSON.stringify(report), 'utf8');
  assert.throws(
    () =>
      transitionArtifactInRun(failing.runDir, failing.artifact, 'approved', 'passed'),
    /不是 'pass'/,
  );
});

test('automation approval rejects blocker findings', async (t) => {
  const run = await makeRun(t, { scope: 'full' });
  await writeGate(run.runDir, 'E-G4', 'pass');
  const report = JSON.parse(readFileSync(run.reviewReport, 'utf8')) as Dict;
  report['findings'] = [
    { code: 'AUTO-001', severity: 'blocker', message: '未归因失败' },
  ];
  writeFileSync(run.reviewReport, JSON.stringify(report), 'utf8');
  assert.throws(
    () => transitionArtifactInRun(run.runDir, run.artifact, 'approved', 'passed'),
    /阻塞项/,
  );
});

test('--gate override wins over profile-derived gate', async (t) => {
  const run = await makeRun(t, { scope: 'incremental' });
  await writeGate(run.runDir, 'E-G4', 'pass');
  // profile 推导 E-C-G4（缺失），显式 E-G4 覆盖后批准通过。
  const approved = transitionArtifactInRun(
    run.runDir,
    run.artifact,
    'approved',
    'passed',
    'E-G4',
  );
  assert.equal(approved['status'], 'approved');
});

test('transition-artifact --gate override is forwarded to the tool plane', async (t) => {
  const run = await makeRun(t, { scope: 'incremental' });
  await writeGate(run.runDir, 'E-G4', 'pass');
  const result = await runCli([
    'transition-artifact',
    '--run-dir',
    run.runDir,
    '--artifact',
    run.artifact,
    '--to',
    'approved',
    '--quality-status',
    'passed',
    '--gate',
    'E-G4',
  ]);
  assert.equal(result.status, 0, result.stderr);
});
