import assert from 'node:assert/strict';
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { sha256File } from '../common.js';
import { sealAutomationBaseline } from '../automation_baseline.js';
import { repoPath, runCli } from './helpers.js';

type Dict = Record<string, unknown>;

const PUBLISH_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'publish',
);

const FILES = [
  {
    fixture: join('code', 'tests', 'order', 'test_tc_1.py'),
    dest: 'tests/order/test_tc_1.py',
    caseId: 'TC-E2E-1',
  },
  {
    fixture: join('code', 'tests', 'order', 'test_tc_2.py'),
    dest: 'tests/order/test_tc_2.py',
    caseId: 'TC-E2E-2',
  },
];

const STAGE_GATES = ['E-G1', 'E-G2', 'E-G3', 'E-G4'];

interface RunHandle {
  root: string;
  runDir: string;
  targetRoot: string;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function readJson(path: string): Promise<Dict> {
  return JSON.parse(await readFile(path, 'utf8')) as Dict;
}

function envelope(artifactType: string): Dict {
  return {
    artifact_id: `${artifactType}-e2e`,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-E2E',
    task_id: 'T-E2E',
    source_refs: [
      { artifact_type: 'test_case_ir', path: 'artifacts/test-case-ir.json' },
    ],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: 'sha256:' + 'd'.repeat(64),
    status: 'draft',
    quality_status: 'pending',
  };
}

/**
 * 用 G1-A/G1-B 的产物形态搭一个可通过 E-G5 的变更运行：
 * 增量计划 + 清单 + 执行报告 + 评审报告 + E-G1..E-G4 门禁。
 */
async function makeRun(t: TestContext): Promise<RunHandle> {
  const root = await mkdtemp(join(tmpdir(), 'atd-e2e-pub-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const runDir = join(root, 'run');
  const codeRoot = join(runDir, 'workspace', 'code');
  const targetRoot = join(root, 'target');
  const artifactsDir = join(runDir, 'artifacts');
  await mkdir(targetRoot, { recursive: true });

  const artifacts: Dict[] = [];
  const planItems: Dict[] = [];
  for (const file of FILES) {
    const destination = join(codeRoot, file.dest);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(PUBLISH_FIXTURES, file.fixture), destination);
    const contentHash = sha256File(destination);
    artifacts.push({
      path: file.dest,
      language: 'python',
      framework: 'pytest',
      content_hash: contentHash,
      generated_by: { agent_id: 'test', run_id: null },
      source_case_ids: [file.caseId],
      keyword_ids: [],
      dependencies: [],
      status: 'generated',
    });
    planItems.push({
      case_id: file.caseId,
      code_artifact: file.dest,
      target_path: file.dest,
      language: 'python',
      framework: 'pytest',
      env_type: 'default',
      testbed: null,
      scenes: ['common'],
      keyword_ids: [],
      shard_id: 'shard-001',
      automation_disposition: 'auto',
      depends_on: [],
    });
  }

  const [pathA, pathB] = FILES.map((file) => file.dest);
  const hashB = (artifacts[1]['content_hash'] as string);

  await writeJson(join(artifactsDir, 'automation-change-set.json'), {
    ...envelope('automation_change_set'),
    cases: {
      added: [],
      removed: [],
      changed: ['TC-E2E-1'],
      unchanged: ['TC-E2E-2'],
    },
    code: {
      affected: [pathA],
      removed: [],
      unaffected: [
        {
          path: pathB,
          content_hash: hashB,
          baseline_content_hash: hashB,
        },
      ],
    },
    warnings: [],
  });
  await writeJson(join(artifactsDir, 'automation-plan-incremental-ir.json'), {
    ...envelope('automation_plan_incremental_ir'),
    code_root: 'workspace/code',
    affected_case_ids: ['TC-E2E-1'],
    items: [
      {
        case_id: 'TC-E2E-1',
        code_artifact: pathA,
        automation_disposition: 'auto',
      },
    ],
    preserved: [{ case_id: 'TC-E2E-2', code_artifact: pathB, content_hash: hashB }],
    removed_code: [],
  });
  await writeJson(join(artifactsDir, 'automation-plan-ir.json'), {
    ...envelope('automation_plan_ir'),
    code_root: 'workspace/code',
    target_root: targetRoot,
    items: planItems,
    shards: [],
  });
  await writeJson(join(artifactsDir, 'code-manifest.json'), {
    ...envelope('code_manifest'),
    code_root: 'workspace/code',
    artifacts,
  });
  await writeJson(join(artifactsDir, 'execution-report-ir.json'), {
    ...envelope('execution_report_ir'),
    runs: [
      {
        run_id: 'RUN-E2E-1',
        adapter: 'pytest-local',
        adapter_version: '1',
        engine: 'pytest',
        engine_version: null,
        env_fingerprint: 'env-e2e',
        code_manifest_hash: 'sha256:' + 'd'.repeat(64),
        started_at: '2026-12-05T10:00:00Z',
        finished_at: '2026-12-05T10:01:00Z',
        results: planItems.map((item) => ({
          case_id: item['case_id'],
          code_artifact: item['code_artifact'],
          status: 'passed',
          duration_ms: 1,
          failure_category: null,
          skip_reason: null,
          message: null,
          evidence: [],
          retry_of: null,
        })),
        artifacts: [],
        metadata: {},
      },
    ],
  });
  await writeJson(join(artifactsDir, 'automation-review-report.json'), {
    ...envelope('automation_review_report'),
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: 'sha256:' + 'e'.repeat(64),
    findings: [],
    target_artifacts: FILES.map((file) => file.dest),
  });

  for (const gate of STAGE_GATES) {
    await writeJson(join(runDir, 'gates', `${gate}.json`), {
      gate,
      status: 'pass',
      blockers: [],
      warnings: [],
      checked_at: '2026-12-05T10:00:00Z',
    });
  }

  return { root, runDir, targetRoot };
}

async function publishApply(run: RunHandle) {
  return runCli([
    'publish-automation-code',
    '--run-dir',
    run.runDir,
    '--target-root',
    run.targetRoot,
    '--apply',
    '--json',
  ]);
}

function seal(run: RunHandle) {
  return sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: join(run.root, 'baseline'),
  });
}

async function checkE5(run: RunHandle) {
  return runCli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
}

test('E2E: apply publish then seal then E-G5 passes', async (t) => {
  const run = await makeRun(t);

  const published = await publishApply(run);
  assert.equal(published.status, 0, published.stderr);
  seal(run);

  const gate = await checkE5(run);
  assert.equal(gate.status, 0, gate.stderr);
  const result = await readJson(join(run.runDir, 'gates', 'E-G5.json'));
  assert.equal(result['gate'], 'E-G5');
  assert.equal(result['status'], 'pass');
  assert.deepEqual(result['blockers'], []);
});

test('E2E: E-G5 fails without a sealed baseline', async (t) => {
  const run = await makeRun(t);
  const published = await publishApply(run);
  assert.equal(published.status, 0, published.stderr);

  const gate = await checkE5(run);
  assert.equal(gate.status, 1);
  const result = await readJson(join(run.runDir, 'gates', 'E-G5.json'));
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).includes('missing_automation_baseline_ir'),
  );
});

test('E2E: target hash drift after seal fails E-G5', async (t) => {
  const run = await makeRun(t);
  const published = await publishApply(run);
  assert.equal(published.status, 0, published.stderr);
  seal(run);

  const drifted = join(run.targetRoot, FILES[0].dest);
  await appendFile(drifted, '\n# post-publish drift\n', 'utf8');

  const gate = await checkE5(run);
  assert.equal(gate.status, 1);
  const result = await readJson(join(run.runDir, 'gates', 'E-G5.json'));
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).includes(
      `publish_target_hash_drift: ${FILES[0].dest}`,
    ),
  );
});

test('E2E: a missing stage gate fails E-G5', async (t) => {
  const run = await makeRun(t);
  const published = await publishApply(run);
  assert.equal(published.status, 0, published.stderr);
  seal(run);

  await rm(join(run.runDir, 'gates', 'E-G2.json'));

  const gate = await checkE5(run);
  assert.equal(gate.status, 1);
  const result = await readJson(join(run.runDir, 'gates', 'E-G5.json'));
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.startsWith('stage_gates_not_passed:'),
    ),
  );
});
