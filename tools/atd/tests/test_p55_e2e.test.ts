import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { schemaForArtifact, validateArtifact } from '../validate.js';
import { sha256File } from '../common.js';
import { repoPath, runCli, tempDir } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'incremental',
);
const SCHEMAS = repoPath('schemas');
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

function manifestEntry(manifest: Dict, path: string): Dict | undefined {
  return (manifest['artifacts'] as Dict[]).find(
    (entry) => entry['path'] === path,
  );
}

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

/** 基线：完整 design → plan → scaffold 链，得到代码文件与清单。 */
async function buildBaseline(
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

/** 新运行：一条变更、一条未变、一条移除。 */
async function buildChangeRun(
  t: TestContext,
): Promise<{ baselineDir: string; runDir: string }> {
  const { baselineDir } = await buildBaseline(t);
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
  return { baselineDir, runDir };
}

test('P5.5 end-to-end: change set → incremental plan → incremental scaffold', async (t) => {
  const { baselineDir, runDir } = await buildChangeRun(t);
  const codeRoot = join(runDir, 'workspace', 'code');

  const changedPath = join(codeRoot, CHANGED_FILE);
  const unchangedPath = join(codeRoot, UNCHANGED_FILE);
  const removedPath = join(codeRoot, REMOVED_FILE);

  const baselineChanged = await readFile(changedPath, 'utf8');
  const baselineUnchanged = await readFile(unchangedPath, 'utf8');
  const baselineManifest = await readJson<Dict>(
    join(baselineDir, 'artifacts', 'code-manifest.json'),
  );

  // 1. 变更集
  await cliOk([
    'automation-change-set',
    '--baseline-dir', baselineDir,
    '--run-dir', runDir,
    '--json',
  ]);
  const changeSet = await readJson<Dict>(
    join(runDir, 'artifacts', 'automation-change-set.json'),
  );
  assert.deepEqual(changeSet['cases'], {
    added: [],
    removed: [REMOVED_CASE],
    changed: [CHANGED_CASE],
    unchanged: [UNCHANGED_CASE],
  });

  // 2. 增量计划
  await cliOk([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);
  const plan = await readJson<Dict>(
    join(runDir, 'artifacts', 'automation-plan-incremental-ir.json'),
  );
  assert.equal(plan['artifact_type'], 'automation_plan_incremental_ir');
  assert.deepEqual(plan['affected_case_ids'], [CHANGED_CASE]);
  assert.deepEqual(
    (plan['preserved'] as Dict[]).map((entry) => entry['case_id']),
    [UNCHANGED_CASE],
  );
  assert.deepEqual(plan['removed_code'], [REMOVED_FILE]);

  // 增量计划必须通过其 JSON Schema 校验，且 schema 注册可用。
  const schemaPath = schemaForArtifact('automation_plan_incremental_ir', SCHEMAS);
  assert.equal(
    schemaPath,
    join(SCHEMAS, 'automation-plan-incremental-ir.schema.json'),
  );
  assert.deepEqual(validateArtifact(plan, schemaPath, SCHEMAS), []);

  // 3. 增量骨架
  await cliOk([
    'scaffold-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);

  const manifest = await readJson<Dict>(
    join(runDir, 'artifacts', 'code-manifest.json'),
  );

  // 受影响文件内容与哈希改变。
  const afterChanged = await readFile(changedPath, 'utf8');
  assert.notEqual(afterChanged, baselineChanged);
  assert.notEqual(
    manifestEntry(manifest, CHANGED_FILE)?.['content_hash'],
    manifestEntry(baselineManifest, CHANGED_FILE)?.['content_hash'],
  );

  // 未受影响文件内容与哈希与基线完全一致。
  assert.equal(await readFile(unchangedPath, 'utf8'), baselineUnchanged);
  assert.equal(
    manifestEntry(manifest, UNCHANGED_FILE)?.['content_hash'],
    manifestEntry(baselineManifest, UNCHANGED_FILE)?.['content_hash'],
  );

  // 移除用例的代码已删除，清单无对应条目。
  assert.ok(!existsSync(removedPath));
  assert.equal(manifestEntry(manifest, REMOVED_FILE), undefined);

  // 清单同时包含受影响与未受影响的用例产物，且哈希与磁盘文件一致。
  const paths = (manifest['artifacts'] as Dict[]).map((entry) => entry['path']);
  assert.deepEqual(paths, ['conftest.py', CHANGED_FILE, UNCHANGED_FILE]);
  assert.equal(
    manifestEntry(manifest, CHANGED_FILE)?.['content_hash'],
    sha256File(changedPath),
  );
  assert.equal(
    manifestEntry(manifest, UNCHANGED_FILE)?.['content_hash'],
    sha256File(unchangedPath),
  );

  // 重跑增量命令幂等：计划与清单 content_hash 不变，受影响内容不变。
  await cliOk([
    'plan-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);
  const replayPlan = await readJson<Dict>(
    join(runDir, 'artifacts', 'automation-plan-incremental-ir.json'),
  );
  await cliOk([
    'scaffold-incremental-automation',
    '--run-dir', runDir,
    '--baseline-dir', baselineDir,
    '--json',
  ]);
  const replayManifest = await readJson<Dict>(
    join(runDir, 'artifacts', 'code-manifest.json'),
  );
  assert.equal(replayPlan['content_hash'], plan['content_hash']);
  assert.equal(replayManifest['content_hash'], manifest['content_hash']);
  assert.equal(await readFile(changedPath, 'utf8'), afterChanged);

  // 整个增量链只做静态生成：没有执行报告、日志或 pytest 缓存。
  assert.ok(!existsSync(join(runDir, 'artifacts', 'execution-report-ir.json')));
  assert.ok(!existsSync(join(runDir, 'logs')));
  assert.ok(!existsSync(join(codeRoot, '.pytest_cache')));
});
