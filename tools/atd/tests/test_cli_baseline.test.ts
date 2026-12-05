import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { pyJsonDumps, sha256File, sha256Text } from '../common.js';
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
    caseId: 'TC-BASE-1',
  },
  {
    fixture: join('code', 'tests', 'order', 'test_tc_2.py'),
    dest: 'tests/order/test_tc_2.py',
    caseId: 'TC-BASE-2',
  },
];

interface RunHandle {
  root: string;
  runDir: string;
  codeRoot: string;
  targetRoot: string;
  baselineDir: string;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function readJson(path: string): Promise<Dict> {
  return JSON.parse(await readFile(path, 'utf8')) as Dict;
}

function envelope(artifactType: string, contentHash = 'sha256:' + 'a'.repeat(64)): Dict {
  return {
    artifact_id: `${artifactType}-1`,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-CLI-BASELINE',
    task_id: 'T-CLI-BASELINE',
    source_refs: [
      { artifact_type: 'test_case_ir', path: 'artifacts/test-case-ir.json' },
    ],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
  };
}

/**
 * 搭一个可发布、可封存的 run。代码清单的 content_hash 与 scaffold 写入口径
 * 一致（只覆盖 code_root 与 artifacts），否则 `verify-automation-baseline`
 * 会判定基线代码清单哈希失配。
 */
async function makeRun(t: TestContext): Promise<RunHandle> {
  const root = await mkdtemp(join(tmpdir(), 'atd-cli-baseline-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const runDir = join(root, 'run');
  const codeRoot = join(runDir, 'workspace', 'code');
  const targetRoot = join(root, 'target');
  const baselineDir = join(root, 'baseline');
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

  const core: Dict = { code_root: 'workspace/code', artifacts };
  const manifestHash = sha256Text(pyJsonDumps(core, { sortKeys: true }));

  await writeJson(join(artifactsDir, 'automation-plan-ir.json'), {
    ...envelope('automation_plan_ir'),
    code_root: 'workspace/code',
    target_root: targetRoot,
    items: planItems,
    shards: [],
  });
  await writeJson(join(artifactsDir, 'code-manifest.json'), {
    ...envelope('code_manifest', manifestHash),
    ...core,
  });
  await writeJson(join(artifactsDir, 'execution-report-ir.json'), {
    ...envelope('execution_report_ir'),
    runs: [],
  });
  await writeJson(join(artifactsDir, 'automation-review-report.json'), {
    ...envelope('automation_review_report'),
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: 'sha256:' + 'b'.repeat(64),
    findings: [],
    target_artifacts: FILES.map((file) => file.dest),
  });

  for (const gate of ['E-G1', 'E-G2', 'E-G3', 'E-G4']) {
    await writeJson(join(runDir, 'gates', `${gate}.json`), {
      gate,
      status: 'pass',
      blockers: [],
      warnings: [],
      checked_at: '2026-12-05T10:00:00Z',
    });
  }

  return { root, runDir, codeRoot, targetRoot, baselineDir };
}

function cli(argv: string[]) {
  return runCli(argv);
}

async function published(run: RunHandle) {
  const result = await cli([
    'publish-automation-code',
    '--run-dir',
    run.runDir,
    '--target-root',
    run.targetRoot,
    '--apply',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

async function sealed(run: RunHandle) {
  return await cli([
    'seal-automation-baseline',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    run.baselineDir,
    '--json',
  ]);
}

/* ------------------------------------------------------------------ */
/* seal-automation-baseline                                            */
/* ------------------------------------------------------------------ */

test('seal writes the baseline artifact and descriptor after publish', async (t) => {
  const run = await makeRun(t);
  await published(run);

  const result = await sealed(run);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout) as Dict;

  const artifactPath = join(
    run.runDir,
    'artifacts',
    'automation-baseline-ir.json',
  );
  const descriptorPath = join(run.baselineDir, 'automation-baseline.json');
  assert.equal(payload['artifact_path'], artifactPath);
  assert.equal(payload['descriptor_path'], descriptorPath);
  assert.equal(existsSync(artifactPath), true);
  assert.equal(existsSync(descriptorPath), true);

  const record = await readJson(
    join(run.runDir, 'artifacts', 'publish-record-ir.json'),
  );
  const manifest = await readJson(
    join(run.runDir, 'artifacts', 'code-manifest.json'),
  );
  const artifact = await readJson(artifactPath);
  const descriptor = await readJson(descriptorPath);

  assert.equal(artifact['artifact_type'], 'automation_baseline_ir');
  assert.equal(artifact['sealed'], true);
  assert.equal(artifact['publish_record_hash'], record['content_hash']);
  assert.equal(artifact['code_manifest_hash'], manifest['content_hash']);
  assert.equal(descriptor['artifact_type'], 'automation_baseline');
  assert.equal(descriptor['publish_record_hash'], record['content_hash']);
  assert.equal(descriptor['code_manifest_hash'], manifest['content_hash']);
  assert.deepEqual(
    (artifact['files'] as Dict[]).map((file) => file['path']),
    FILES.map((file) => file.dest).sort(),
  );
});

test('seal without a publish record exits 1', async (t) => {
  const run = await makeRun(t);

  const result = await sealed(run);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /缺少发布记录/);
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'automation-baseline-ir.json')),
    false,
  );
  assert.equal(existsSync(run.baselineDir), false);
});

/* ------------------------------------------------------------------ */
/* verify-automation-baseline                                          */
/* ------------------------------------------------------------------ */

test('verify passes, fails on target drift, and fails on a missing descriptor', async (t) => {
  const run = await makeRun(t);
  await published(run);
  const seal = await sealed(run);
  assert.equal(seal.status, 0, seal.stderr);

  const pass = await cli([
    'verify-automation-baseline',
    '--baseline-dir',
    run.baselineDir,
    '--target-root',
    run.targetRoot,
    '--json',
  ]);
  assert.equal(pass.status, 0, pass.stderr);
  const passPayload = JSON.parse(pass.stdout) as Dict;
  assert.equal(passPayload['status'], 'pass');
  assert.deepEqual(passPayload['blockers'], []);

  /* 目标文件漂移后校验必须失败。 */
  const drifted = join(run.targetRoot, FILES[0].dest);
  await writeFile(drifted, '# drifted\n', 'utf8');
  const drift = await cli([
    'verify-automation-baseline',
    '--baseline-dir',
    run.baselineDir,
    '--target-root',
    run.targetRoot,
    '--json',
  ]);
  assert.equal(drift.status, 1);
  const driftPayload = JSON.parse(drift.stdout) as Dict;
  assert.equal(driftPayload['status'], 'fail');
  assert.ok(
    (driftPayload['blockers'] as string[]).some((blocker) =>
      blocker.startsWith('baseline_target_hash_mismatch:'),
    ),
  );

  /* 缺少描述符时校验必须失败。 */
  const emptyBaseline = join(run.root, 'missing-baseline');
  await mkdir(emptyBaseline, { recursive: true });
  const missing = await cli([
    'verify-automation-baseline',
    '--baseline-dir',
    emptyBaseline,
    '--json',
  ]);
  assert.equal(missing.status, 1);
  const missingPayload = JSON.parse(missing.stdout) as Dict;
  assert.ok(
    (missingPayload['blockers'] as string[]).some((blocker) =>
      blocker.startsWith('missing_automation_baseline_descriptor:'),
    ),
  );
});

/* ------------------------------------------------------------------ */
/* validate registry                                                   */
/* ------------------------------------------------------------------ */

test('validate --run-dir accepts automation_baseline_ir after seal', async (t) => {
  const run = await makeRun(t);
  await published(run);
  const seal = await sealed(run);
  assert.equal(seal.status, 0, seal.stderr);

  const cleanRun = join(run.root, 'validate-run');
  await mkdir(join(cleanRun, 'artifacts'), { recursive: true });
  await cp(
    join(run.runDir, 'artifacts', 'automation-baseline-ir.json'),
    join(cleanRun, 'artifacts', 'automation-baseline-ir.json'),
  );

  const result = await cli(['validate', '--run-dir', cleanRun]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /已校验 1 个产物/);
});
