import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { repoPath, runCli, tempDir } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'incremental',
);
const PROJECT = 'P-INC';
const TASK = 'T-INC';

const CHANGED_CASE = 'TC-INC-1';
const UNCHANGED_CASE = 'TC-INC-2';
const REMOVED_CASE = 'TC-INC-3';
const CHANGED_FILE = 'tests/auth/test_tc_inc_1.py';
const UNCHANGED_FILE = 'tests/order/test_tc_inc_2.py';
const REMOVED_FILE = 'tests/order/test_tc_inc_3.py';

type Dict = Record<string, any>;

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function cliOk(args: string[]): Promise<string> {
  const result = await runCli(args);
  assert.equal(
    result.status,
    0,
    `${args.join(' ')}\n${result.stdout}\n${result.stderr}`,
  );
  return result.stdout;
}

async function cliJson(args: string[]): Promise<Dict> {
  return JSON.parse(await cliOk(args)) as Dict;
}

/** 基线用例：去掉 TC-INC-4，得到“变更 / 未变 / 移除”各一条。 */
async function loadThreeCases(): Promise<Dict> {
  const caseIr = await readJson<Dict>(
    join(FIXTURES, 'baseline-test-case-ir.json'),
  );
  caseIr['test_cases'] = (caseIr['test_cases'] as Dict[]).filter(
    (entry) => entry['case_id'] !== 'TC-INC-4',
  );
  return caseIr;
}

async function writeRunArtifacts(dir: string, caseIr: Dict): Promise<void> {
  await mkdir(join(dir, 'artifacts'), { recursive: true });
  await writeJson(join(dir, 'artifacts', 'test-case-ir.json'), caseIr);
  await copyFile(
    join(FIXTURES, 'automation-design-ir.json'),
    join(dir, 'artifacts', 'automation-design-ir.json'),
  );
}

async function makeBaseline(
  t: TestContext,
): Promise<{ baselineDir: string }> {
  const dir = await tempDir(t);
  const baselineDir = join(dir.path, 'baseline');
  await writeRunArtifacts(baselineDir, await loadThreeCases());
  await cliOk([
    'plan-automation',
    '--run-dir', baselineDir,
    '--project', PROJECT,
    '--task', TASK,
    '--json',
  ]);
  await cliOk([
    'scaffold-automation',
    '--run-dir', baselineDir,
    '--project', PROJECT,
    '--task', TASK,
    '--json',
  ]);
  return { baselineDir };
}

/** 新运行：复制基线 workspace 与清单，替换用例后重新规划。 */
async function makeRun(
  t: TestContext,
  baselineDir: string,
  runCases: Dict,
): Promise<string> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  await writeRunArtifacts(runDir, runCases);
  await cp(join(baselineDir, 'workspace'), join(runDir, 'workspace'), {
    recursive: true,
  });
  await copyFile(
    join(baselineDir, 'artifacts', 'code-manifest.json'),
    join(runDir, 'artifacts', 'code-manifest.json'),
  );
  await cliOk([
    'plan-automation',
    '--run-dir', runDir,
    '--project', PROJECT,
    '--task', TASK,
    '--json',
  ]);
  return runDir;
}

async function makeChangeRun(
  t: TestContext,
): Promise<{ baselineDir: string; runDir: string }> {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadThreeCases());
  const changed = (runCases['test_cases'] as Dict[]).find(
    (entry) => entry['case_id'] === CHANGED_CASE,
  );
  assert.ok(changed);
  changed['title'] = '登录成功（更新）';
  changed['steps'] = ['打开登录页', '提交新凭证'];
  runCases['test_cases'] = (runCases['test_cases'] as Dict[]).filter(
    (entry) => entry['case_id'] !== REMOVED_CASE,
  );
  const runDir = await makeRun(t, baselineDir, runCases);
  return { baselineDir, runDir };
}

function manifestEntry(manifest: Dict, path: string): Dict | undefined {
  return (manifest['artifacts'] as Dict[]).find(
    (entry) => entry['path'] === path,
  );
}

test('plan-incremental-automation writes affected/preserved/removed counts', async (t) => {
  const { baselineDir, runDir } = await makeChangeRun(t);

  const plan = await cliJson([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  const planPath = join(
    runDir,
    'artifacts',
    'automation-plan-incremental-ir.json',
  );
  assert.ok(existsSync(planPath));
  assert.deepEqual(plan, await readJson<Dict>(planPath));

  assert.deepEqual(plan['affected_case_ids'], [CHANGED_CASE]);
  assert.deepEqual(plan['preserved'], [
    {
      case_id: UNCHANGED_CASE,
      code_artifact: UNCHANGED_FILE,
      content_hash: (manifestEntry(
        await readJson<Dict>(join(baselineDir, 'artifacts', 'code-manifest.json')),
        UNCHANGED_FILE,
      ) as Dict)['content_hash'],
    },
  ]);
  assert.deepEqual(plan['removed_code'], [REMOVED_FILE]);
  assert.deepEqual(plan['summary'], {
    affected_cases: 1,
    preserved_cases: 1,
    removed_code: 1,
    affected_code: 1,
  });

  const text = await cliOk([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
  ]);
  assert.match(text, /受影响 1/);
  assert.match(text, /保留 1/);
  assert.match(text, /移除代码 1/);
  assert.ok(text.includes(planPath));
});

test('scaffold-incremental-automation updates only affected code and removes deleted cases', async (t) => {
  const { baselineDir, runDir } = await makeChangeRun(t);
  await cliOk([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  const codeRoot = join(runDir, 'workspace', 'code');
  const changedPath = join(codeRoot, CHANGED_FILE);
  const unchangedPath = join(codeRoot, UNCHANGED_FILE);
  const removedPath = join(codeRoot, REMOVED_FILE);
  const conftestPath = join(codeRoot, 'conftest.py');

  const beforeChanged = await readFile(changedPath, 'utf8');
  const beforeUnchanged = await readFile(unchangedPath, 'utf8');
  const beforeConftest = await readFile(conftestPath, 'utf8');
  const beforeManifest = await readJson<Dict>(
    join(runDir, 'artifacts', 'code-manifest.json'),
  );

  const manifest = await cliJson([
    'scaffold-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  // 只有受影响文件被重写。
  assert.notEqual(await readFile(changedPath, 'utf8'), beforeChanged);
  assert.equal(await readFile(unchangedPath, 'utf8'), beforeUnchanged);
  assert.equal(await readFile(conftestPath, 'utf8'), beforeConftest);

  // 未变文件哈希保持不变，受影响文件哈希更新。
  assert.equal(
    manifestEntry(manifest, UNCHANGED_FILE)?.['content_hash'],
    manifestEntry(beforeManifest, UNCHANGED_FILE)?.['content_hash'],
  );
  assert.notEqual(
    manifestEntry(manifest, CHANGED_FILE)?.['content_hash'],
    manifestEntry(beforeManifest, CHANGED_FILE)?.['content_hash'],
  );

  // 移除用例的代码被删除，清单条目消失。
  assert.ok(!existsSync(removedPath));
  assert.equal(manifestEntry(manifest, REMOVED_FILE), undefined);
  assert.deepEqual(
    (manifest['artifacts'] as Dict[]).map((entry) => entry['path']),
    ['conftest.py', CHANGED_FILE, UNCHANGED_FILE],
  );

  const text = await cliOk([
    'scaffold-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
  ]);
  assert.match(text, /更新 1/);
  assert.match(text, /移除 1/);
});

test('re-running both incremental commands is idempotent', async (t) => {
  const { baselineDir, runDir } = await makeChangeRun(t);

  const firstPlan = await cliJson([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);
  const firstManifest = await cliJson([
    'scaffold-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);
  const changedPath = join(runDir, 'workspace', 'code', CHANGED_FILE);
  const firstChanged = await readFile(changedPath, 'utf8');

  const secondPlan = await cliJson([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);
  const secondManifest = await cliJson([
    'scaffold-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  assert.equal(secondPlan['content_hash'], firstPlan['content_hash']);
  assert.equal(secondManifest['content_hash'], firstManifest['content_hash']);
  assert.deepEqual(secondManifest['artifacts'], firstManifest['artifacts']);
  assert.equal(await readFile(changedPath, 'utf8'), firstChanged);
});

test('missing baseline manifest exits 1', async (t) => {
  const { baselineDir, runDir } = await makeChangeRun(t);
  await rm(join(baselineDir, 'artifacts', 'code-manifest.json'));

  const result = await runCli([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /code-manifest\.json/);
});

test('preserved hash mismatch exits 1', async (t) => {
  const { baselineDir, runDir } = await makeChangeRun(t);
  await cliOk([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  const manifest = await readJson<Dict>(manifestPath);
  const entry = manifestEntry(manifest, UNCHANGED_FILE);
  assert.ok(entry);
  entry['content_hash'] =
    'sha256:0000000000000000000000000000000000000000000000000000000000000000';
  await writeJson(manifestPath, manifest);

  const result = await runCli([
    'scaffold-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /preserved code hash mismatch/);
});
