import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  isAutomationArtifactType,
  setAutomationProfile,
} from '../automation_profile.js';
import { initRun } from '../init_run.js';
import { allowedGatesForRun, transitionArtifactInRun } from '../lifecycle.js';
import { readJson, runCli, tempDir } from './helpers.js';

type Dict = Record<string, any>;

const ZERO_HASH = 'sha256:' + '0'.repeat(64);

/** 自动化评审报告 envelope，内容哈希会在迁移到 validating 时封存。 */
function automationReviewReport(): Dict {
  return {
    artifact_id: 'ARR-1',
    artifact_type: 'automation_review_report',
    schema_version: '1.0',
    project_id: 'P-AUTO',
    task_id: 'T-AUTO',
    source_refs: [{ artifact_type: 'conflict_ir', path: 'artifacts/source.json' }],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: ZERO_HASH,
    status: 'draft',
    quality_status: 'pending',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: ZERO_HASH,
    findings: [],
    target_artifacts: ['CF-AUTO-1'],
    checked_at: '2026-12-05T10:00:00Z',
  };
}

function writeGate(runDir: string, gate: string, status = 'pass'): void {
  writeFileSync(
    join(runDir, 'gates', `${gate}.json`),
    JSON.stringify({ status }),
    'utf8',
  );
}

interface AutomationRun {
  runDir: string;
  /** 已推进到 review_pending 的自动化评审报告（自动化产物）。 */
  reviewPath: string;
}

async function makeFullAutomationRun(
  t: TestContext,
  scope: 'full' | 'incremental' = 'full',
): Promise<AutomationRun> {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# Requirements\nautomation gate policy\n', 'utf8');
  const runDir = initRun(dir.path, 'P-AUTO', 'RUN-AUTO', [doc], 'first-design', {
    automation: { enabled: true, scope },
  });
  const reviewPath = join(runDir, 'artifacts', 'automation-review-report.json');
  writeFileSync(reviewPath, JSON.stringify(automationReviewReport()), 'utf8');
  transitionArtifactInRun(runDir, reviewPath, 'validating');
  transitionArtifactInRun(runDir, reviewPath, 'review_pending');
  return { runDir, reviewPath };
}

function disabledProfile() {
  return {
    enabled: false as const,
    scope: 'off' as const,
    scenes: ['common'],
    execution_adapter: 'pytest-local',
    profile_source: 'plan-workflow' as const,
  };
}

test('automation artifacts map to E-G4/E-G5 for full scope', async (t) => {
  const run = await makeFullAutomationRun(t, 'full');
  const runJson = (await readJson(join(run.runDir, 'run.json'))) as Dict;
  assert.deepEqual(
    allowedGatesForRun(runJson, 'automation_review_report', 'approval'),
    ['E-G4'],
  );
  assert.deepEqual(
    allowedGatesForRun(runJson, 'automation_review_report', 'publish'),
    ['E-G5'],
  );
  assert.equal(isAutomationArtifactType('automation_review_report'), true);
  assert.equal(isAutomationArtifactType('execution_report_ir'), true);
  assert.equal(isAutomationArtifactType('review_report'), false);
});

test('automation artifacts map to E-C-G4/E-C-G5 for incremental scope', async (t) => {
  const run = await makeFullAutomationRun(t, 'incremental');
  const runJson = (await readJson(join(run.runDir, 'run.json'))) as Dict;
  assert.deepEqual(
    allowedGatesForRun(runJson, 'automation_review_report', 'approval'),
    ['E-C-G4'],
  );
  assert.deepEqual(
    allowedGatesForRun(runJson, 'automation_review_report', 'publish'),
    ['E-C-G5'],
  );
});

test('design G4 cannot approve an automation artifact', async (t) => {
  const run = await makeFullAutomationRun(t);
  writeGate(run.runDir, 'G4', 'pass');
  assert.throws(
    () =>
      transitionArtifactInRun(
        run.runDir,
        run.reviewPath,
        'approved',
        'passed',
        'G4',
      ),
    /不允许/,
  );
});

test('E-C-G5 cannot approve a full-scope automation artifact', async (t) => {
  const run = await makeFullAutomationRun(t);
  const runJson = (await readJson(join(run.runDir, 'run.json'))) as Dict;
  const allowed = allowedGatesForRun(
    runJson,
    'automation_review_report',
    'approval',
  );
  assert.ok(!allowed.includes('E-C-G5'));
  writeGate(run.runDir, 'E-C-G5', 'pass');
  assert.throws(
    () =>
      transitionArtifactInRun(
        run.runDir,
        run.reviewPath,
        'approved',
        'passed',
        'E-C-G5',
      ),
    /不允许/,
  );
});

test('design artifacts reject automation gates', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(dir.path, 'P-DESIGN', 'RUN-DESIGN', [doc]);
  const artifact = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(
    artifact,
    JSON.stringify({
      artifact_id: 'CF-1',
      artifact_type: 'conflict_ir',
      status: 'review_pending',
      quality_status: 'pending',
      content_hash: ZERO_HASH,
    }),
    'utf8',
  );
  const runJson = (await readJson(join(runDir, 'run.json'))) as Dict;
  assert.deepEqual(allowedGatesForRun(runJson, 'conflict_ir', 'approval'), ['G4']);
  writeGate(runDir, 'E-G4', 'pass');
  assert.throws(
    () =>
      transitionArtifactInRun(
        runDir,
        artifact,
        'approved',
        'passed',
        'E-G4',
      ),
    /不允许/,
  );
});

test('full automation approval accepts the derived E-G4 gate', async (t) => {
  const run = await makeFullAutomationRun(t);
  writeGate(run.runDir, 'E-G4', 'pass');
  const approved = transitionArtifactInRun(
    run.runDir,
    run.reviewPath,
    'approved',
    'passed',
  );
  assert.equal(approved['status'], 'approved');
});

test('renaming code-manifest artifact_type cannot reach design G4/G5', async (t) => {
  const run = await makeFullAutomationRun(t);
  const runJson = (await readJson(join(run.runDir, 'run.json'))) as Dict;
  const manifestPath = join(run.runDir, 'artifacts', 'code-manifest.json');
  writeFileSync(
    manifestPath,
    JSON.stringify({
      artifact_id: 'CMIR-SPOOF',
      artifact_type: 'test_case_ir',
      schema_version: '1.0',
      project_id: 'P-AUTO',
      task_id: 'RUN-AUTO',
      source_refs: [],
      created_by: 'test',
      created_at: '2026-12-05T10:00:00Z',
      version: 1,
      content_hash: ZERO_HASH,
      status: 'draft',
      quality_status: 'pending',
      code_root: 'workspace/code',
      artifacts: [],
    }),
    'utf8',
  );

  // 规范文件名优先：即使 artifact_type 被改成设计类型，仍映射到自动化门禁。
  assert.deepEqual(
    allowedGatesForRun(
      runJson,
      'test_case_ir',
      'approval',
      'artifacts/code-manifest.json',
    ),
    ['E-G4'],
  );
  assert.deepEqual(
    allowedGatesForRun(
      runJson,
      'test_case_ir',
      'publish',
      'artifacts/code-manifest.json',
    ),
    ['E-G5'],
  );

  // 生产迁移路径直接拒绝伪造类型，而不是按设计 G4 批准。
  writeGate(run.runDir, 'G4', 'pass');
  assert.throws(
    () =>
      transitionArtifactInRun(
        run.runDir,
        manifestPath,
        'approved',
        'passed',
        'G4',
      ),
    /伪造/,
  );
});

test('set-automation-profile cannot disable a run with automation artifacts', async (t) => {
  const run = await makeFullAutomationRun(t);
  assert.throws(
    () => setAutomationProfile(run.runDir, disabledProfile()),
    /已存在自动化产物/,
  );
  const runJson = (await readJson(join(run.runDir, 'run.json'))) as Dict;
  assert.equal(runJson['capability_profile']['automation']['enabled'], true);
});

test('set-automation-profile cannot downgrade full scope with automation artifacts', async (t) => {
  const run = await makeFullAutomationRun(t, 'full');
  assert.throws(
    () =>
      setAutomationProfile(run.runDir, {
        enabled: true,
        scope: 'incremental',
        scenes: ['common'],
        execution_adapter: 'pytest-local',
        profile_source: 'plan-workflow',
      }),
    /已存在自动化产物/,
  );
});

test('set-automation-profile --force records a decision before disabling', async (t) => {
  const run = await makeFullAutomationRun(t);
  const profile = setAutomationProfile(run.runDir, disabledProfile(), {
    force: true,
    forceReason: 'human approved disabling automation',
  });
  assert.equal(profile.enabled, false);
  const decisions = readdirSync(join(run.runDir, 'decisions')).filter((name) =>
    name.endsWith('.json'),
  );
  assert.ok(decisions.length > 0, 'expected a recorded decision');
});

test('transition-artifact CLI rejects a design gate for an automation artifact', async (t) => {
  const run = await makeFullAutomationRun(t);
  writeGate(run.runDir, 'G4', 'pass');
  const result = await runCli([
    'transition-artifact',
    '--run-dir',
    run.runDir,
    '--artifact',
    run.reviewPath,
    '--to',
    'approved',
    '--quality-status',
    'passed',
    '--gate',
    'G4',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /不允许/);
});
