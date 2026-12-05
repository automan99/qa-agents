import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { sha256File } from '../common.js';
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
    caseId: 'TC-PUB-1',
  },
  {
    fixture: join('code', 'tests', 'order', 'test_tc_2.py'),
    dest: 'tests/order/test_tc_2.py',
    caseId: 'TC-PUB-2',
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

function envelope(artifactType: string): Dict {
  return {
    artifact_id: `${artifactType}-1`,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-CLI-PUBLISH',
    task_id: 'T-CLI-PUBLISH',
    source_refs: [
      { artifact_type: 'test_case_ir', path: 'artifacts/test-case-ir.json' },
    ],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: 'sha256:' + 'a'.repeat(64),
    status: 'draft',
    quality_status: 'pending',
  };
}

async function makeRun(t: TestContext): Promise<RunHandle> {
  const root = await mkdtemp(join(tmpdir(), 'atd-cli-pub-'));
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

  return {
    root,
    runDir,
    codeRoot,
    targetRoot,
    baselineDir: join(root, 'baseline'),
  };
}

/** E-C-G1 需要：change set、增量计划与完整计划。 */
async function makeChangeRun(t: TestContext): Promise<{ runDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-cli-cg-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const runDir = join(root, 'run');
  const artifactsDir = join(runDir, 'artifacts');
  const pathA = 'tests/order/test_tc_1.py';
  const pathB = 'tests/order/test_tc_2.py';

  await writeJson(join(artifactsDir, 'automation-change-set.json'), {
    ...envelope('automation_change_set'),
    cases: {
      added: [],
      removed: [],
      changed: ['TC-PUB-1'],
      unchanged: ['TC-PUB-2'],
    },
    code: {
      affected: [pathA],
      removed: [],
      unaffected: [
        {
          path: pathB,
          content_hash: 'sha256:' + 'c'.repeat(64),
          baseline_content_hash: 'sha256:' + 'c'.repeat(64),
        },
      ],
    },
    warnings: [],
  });
  await writeJson(join(artifactsDir, 'automation-plan-incremental-ir.json'), {
    ...envelope('automation_plan_incremental_ir'),
    code_root: 'workspace/code',
    affected_case_ids: ['TC-PUB-1'],
    items: [
      {
        case_id: 'TC-PUB-1',
        code_artifact: pathA,
        automation_disposition: 'auto',
      },
    ],
    preserved: [{ case_id: 'TC-PUB-2', code_artifact: pathB }],
    removed_code: [],
  });
  await writeJson(join(artifactsDir, 'automation-plan-ir.json'), {
    ...envelope('automation_plan_ir'),
    code_root: 'workspace/code',
    items: [
      {
        case_id: 'TC-PUB-1',
        code_artifact: pathA,
        automation_disposition: 'auto',
      },
      {
        case_id: 'TC-PUB-2',
        code_artifact: pathB,
        automation_disposition: 'auto',
      },
    ],
  });

  return { runDir };
}

function targetPath(run: RunHandle, relative: string): string {
  return join(run.targetRoot, relative);
}

function cli(argv: string[]) {
  return runCli(argv);
}

/* ------------------------------------------------------------------ */
/* publish-automation-code                                             */
/* ------------------------------------------------------------------ */

test('publish dry-run exits 0, records applied:false, and writes no target files', async (t) => {
  const handle = await makeRun(t);

  const result = await cli([
    'publish-automation-code',
    '--run-dir',
    handle.runDir,
    '--target-root',
    handle.targetRoot,
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout) as Dict;
  assert.equal(payload['applied'], false);
  assert.equal(payload['copied'], 0);
  assert.equal(payload['skipped'], 0);
  assert.equal(payload['conflicts'], 0);

  const recordPath = join(handle.runDir, 'artifacts', 'publish-record-ir.json');
  assert.equal(payload['record_path'], recordPath);
  const record = await readJson(recordPath);
  assert.equal(record['artifact_type'], 'publish_record_ir');
  assert.equal(record['applied'], false);
  for (const file of FILES) {
    assert.equal(existsSync(targetPath(handle, file.dest)), false);
  }
});

test('publish --apply copies files and records matching hashes', async (t) => {
  const handle = await makeRun(t);

  const result = await cli([
    'publish-automation-code',
    '--run-dir',
    handle.runDir,
    '--target-root',
    handle.targetRoot,
    '--apply',
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout) as Dict;
  assert.equal(payload['applied'], true);
  assert.equal(payload['copied'], FILES.length);

  const record = await readJson(
    join(handle.runDir, 'artifacts', 'publish-record-ir.json'),
  );
  const files = record['files'] as Dict[];
  assert.equal(files.length, FILES.length);
  for (const file of files) {
    const relative = String(file['path']);
    const sourceHash = sha256File(join(handle.codeRoot, relative));
    const destination = targetPath(handle, relative);
    assert.equal(existsSync(destination), true);
    assert.equal(sha256File(destination), sourceHash);
    assert.equal(file['status'], 'copied');
    assert.equal(file['source_hash'], sourceHash);
    assert.equal(file['target_hash'], sourceHash);
  }
});

test('publish exits 1 on a conflicting target file without overwriting it', async (t) => {
  const handle = await makeRun(t);
  const conflict = targetPath(handle, FILES[0].dest);
  await mkdir(dirname(conflict), { recursive: true });
  await writeFile(conflict, '# local changes\n', 'utf8');
  const before = statSync(conflict).ino;

  const result = await cli([
    'publish-automation-code',
    '--run-dir',
    handle.runDir,
    '--target-root',
    handle.targetRoot,
    '--apply',
    '--json',
  ]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /目标冲突/);
  assert.equal(await readFile(conflict, 'utf8'), '# local changes\n');
  assert.equal(statSync(conflict).ino, before);

  const record = await readJson(
    join(handle.runDir, 'artifacts', 'publish-record-ir.json'),
  );
  assert.equal((record['summary'] as Dict)['conflicts'], 1);
  assert.ok(
    (record['files'] as Dict[]).some((file) => file['status'] === 'conflict'),
  );
});

/* ------------------------------------------------------------------ */
/* E-G5                                                                */
/* ------------------------------------------------------------------ */

test('E-G5 passes after apply and fails on dry-run or missing gates', async (t) => {
  const handle = await makeRun(t);
  const applied = await cli([
    'publish-automation-code',
    '--run-dir',
    handle.runDir,
    '--target-root',
    handle.targetRoot,
    '--apply',
    '--json',
  ]);
  assert.equal(applied.status, 0, applied.stderr);

  const sealed = await cli([
    'seal-automation-baseline',
    '--run-dir',
    handle.runDir,
    '--baseline-dir',
    handle.baselineDir,
    '--json',
  ]);
  assert.equal(sealed.status, 0, sealed.stderr);

  const pass = await cli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    handle.runDir,
    '--json',
  ]);
  assert.equal(pass.status, 0, pass.stderr);
  const passGate = await readJson(join(handle.runDir, 'gates', 'E-G5.json'));
  assert.equal(passGate['status'], 'pass');

  /* dry-run 覆盖发布记录后 E-G5 必须失败。 */
  const dryRun = await cli([
    'publish-automation-code',
    '--run-dir',
    handle.runDir,
    '--target-root',
    handle.targetRoot,
    '--json',
  ]);
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const onDryRun = await cli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    handle.runDir,
    '--json',
  ]);
  assert.equal(onDryRun.status, 1);
  const dryGate = await readJson(join(handle.runDir, 'gates', 'E-G5.json'));
  assert.equal(dryGate['status'], 'fail');
  assert.ok(
    (dryGate['blockers'] as string[]).includes('publish_record_not_applied'),
  );

  /* 缺少阶段门禁时 E-G5 失败。 */
  const missing = await makeRun(t);
  const missingApply = await cli([
    'publish-automation-code',
    '--run-dir',
    missing.runDir,
    '--target-root',
    missing.targetRoot,
    '--apply',
    '--json',
  ]);
  assert.equal(missingApply.status, 0, missingApply.stderr);
  await rm(join(missing.runDir, 'gates', 'E-G4.json'));
  const onMissing = await cli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    missing.runDir,
    '--json',
  ]);
  assert.equal(onMissing.status, 1);
  const missingGate = await readJson(
    join(missing.runDir, 'gates', 'E-G5.json'),
  );
  assert.equal(missingGate['status'], 'fail');
  assert.ok(
    (missingGate['blockers'] as string[]).some((blocker) =>
      blocker.startsWith('stage_gates_not_passed:'),
    ),
  );
});

/* ------------------------------------------------------------------ */
/* E-C-G1                                                              */
/* ------------------------------------------------------------------ */

test('E-C-G1 writes gates/E-C-G1.json and exits with the module result', async (t) => {
  const { runDir } = await makeChangeRun(t);

  const pass = await cli([
    'check-automation-gate',
    '--gate',
    'E-C-G1',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(pass.status, 0, pass.stderr);
  const passGate = await readJson(join(runDir, 'gates', 'E-C-G1.json'));
  assert.equal(passGate['gate'], 'E-C-G1');
  assert.equal(passGate['status'], 'pass');

  await rm(join(runDir, 'artifacts', 'automation-change-set.json'));
  const fail = await cli([
    'check-automation-gate',
    '--gate',
    'E-C-G1',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(fail.status, 1);
  const failGate = await readJson(join(runDir, 'gates', 'E-C-G1.json'));
  assert.equal(failGate['status'], 'fail');
  assert.ok(
    (failGate['blockers'] as string[]).includes('missing_change_set'),
  );
});

/* ------------------------------------------------------------------ */
/* validate registry                                                   */
/* ------------------------------------------------------------------ */

test('validate --run-dir accepts publish_record_ir', async (t) => {
  const handle = await makeRun(t);
  const applied = await cli([
    'publish-automation-code',
    '--run-dir',
    handle.runDir,
    '--target-root',
    handle.targetRoot,
    '--apply',
    '--json',
  ]);
  assert.equal(applied.status, 0, applied.stderr);

  const cleanRun = join(handle.root, 'validate-run');
  await mkdir(join(cleanRun, 'artifacts'), { recursive: true });
  await cp(
    join(handle.runDir, 'artifacts', 'publish-record-ir.json'),
    join(cleanRun, 'artifacts', 'publish-record-ir.json'),
  );

  const result = await cli(['validate', '--run-dir', cleanRun]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /已校验 1 个产物/);
});
