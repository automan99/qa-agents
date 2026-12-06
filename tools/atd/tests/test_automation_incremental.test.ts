import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { planIncrementalAutomation } from '../automation_incremental.js';
import { planAutomation } from '../automation_plan.js';
import {
  scaffoldAutomation,
  scaffoldIncrementalAutomation,
} from '../automation_scaffold.js';
import {
  ValueError,
  sha256File,
} from '../common.js';
import { manifestContentHash } from '../code_sync.js';
import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'incremental',
);
const SCHEMAS = repoPath('schemas');
const SCHEMA_PATH = join(
  SCHEMAS,
  'automation-plan-incremental-ir.schema.json',
);
const PROJECT = 'P-INC';
const TASK = 'T-INC';

type Dict = Record<string, any>;

interface TestContext {
  after: (fn: () => void | Promise<void>) => void;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function makeTempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function loadJsonFile(path: string): Promise<Dict> {
  return JSON.parse(await readFile(path, 'utf8')) as Dict;
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function loadBaselineCases(): Promise<Dict> {
  return loadJsonFile(join(FIXTURES, 'baseline-test-case-ir.json'));
}

async function writeCaseIr(dir: string, caseIr: Dict): Promise<void> {
  await mkdir(join(dir, 'artifacts'), { recursive: true });
  await writeJsonFile(join(dir, 'artifacts', 'test-case-ir.json'), caseIr);
  await cp(
    join(FIXTURES, 'automation-design-ir.json'),
    join(dir, 'artifacts', 'automation-design-ir.json'),
  );
}

/** 生成基线目录：真实执行计划 + 完整脚手架，得到基线清单与代码哈希。 */
async function makeBaseline(
  t: TestContext,
): Promise<{ baselineDir: string }> {
  const baselineDir = await makeTempDir(t, 'atd-inc-baseline-');
  await writeCaseIr(baselineDir, await loadBaselineCases());
  planAutomation({ runDir: baselineDir, projectId: PROJECT, taskId: TASK });
  scaffoldAutomation({ runDir: baselineDir, projectId: PROJECT, taskId: TASK });
  return { baselineDir };
}

/** 生成新运行目录：复制基线代码与清单，仅替换用例并重算计划。 */
async function makeRun(
  t: TestContext,
  baselineDir: string,
  runCaseIr: Dict,
): Promise<string> {
  const runDir = await makeTempDir(t, 'atd-inc-run-');
  await writeCaseIr(runDir, runCaseIr);
  await cp(join(baselineDir, 'workspace'), join(runDir, 'workspace'), {
    recursive: true,
  });
  await cp(
    join(baselineDir, 'artifacts', 'code-manifest.json'),
    join(runDir, 'artifacts', 'code-manifest.json'),
  );
  planAutomation({ runDir, projectId: PROJECT, taskId: TASK });
  return runDir;
}

function patchCase(caseIr: Dict, caseId: string, patch: Dict): void {
  const testCase = (caseIr['test_cases'] as Dict[]).find(
    (entry) => entry['case_id'] === caseId,
  );
  assert.ok(testCase, `missing case ${caseId}`);
  Object.assign(testCase, patch);
}

function removeCase(caseIr: Dict, caseId: string): void {
  caseIr['test_cases'] = (caseIr['test_cases'] as Dict[]).filter(
    (entry) => entry['case_id'] !== caseId,
  );
}

function addCase(caseIr: Dict, testCase: Dict): void {
  (caseIr['test_cases'] as Dict[]).push(testCase);
}

function manifestEntry(manifest: Dict, path: string): Dict | undefined {
  return (manifest['artifacts'] as Dict[]).find(
    (entry) => entry['path'] === path,
  );
}

test('incremental plan keeps only the changed case and preserves baseline hashes', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  patchCase(runCases, 'TC-INC-1', {
    title: '登录成功（更新）',
    steps: ['打开登录页', '提交新凭证'],
  });
  const runDir = await makeRun(t, baselineDir, runCases);

  const { plan } = planIncrementalAutomation({ runDir, baselineDir });

  assert.deepEqual(plan['affected_case_ids'], ['TC-INC-1']);
  const items = plan['items'] as Dict[];
  assert.equal(items.length, 1);
  assert.equal(items[0]['case_id'], 'TC-INC-1');

  const preserved = plan['preserved'] as Dict[];
  assert.deepEqual(
    preserved.map((entry) => entry['case_id']),
    ['TC-INC-2', 'TC-INC-3', 'TC-INC-4'],
  );

  const baselineManifest = await loadJsonFile(
    join(baselineDir, 'artifacts', 'code-manifest.json'),
  );
  for (const entry of preserved) {
    assert.equal(
      entry['content_hash'],
      manifestEntry(baselineManifest, entry['code_artifact'])?.['content_hash'],
    );
  }

  assert.deepEqual(plan['summary'], {
    affected_cases: 1,
    preserved_cases: 3,
    removed_code: 0,
    affected_code: 1,
  });

  const replay = planIncrementalAutomation({ runDir, baselineDir });
  assert.equal(replay.plan['content_hash'], plan['content_hash']);
});

test('added cases become affected and removed cases become removed code', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  removeCase(runCases, 'TC-INC-3');
  addCase(runCases, {
    case_id: 'TC-INC-5',
    title: '新增订单',
    module: 'order',
    priority: 'P2',
    steps: ['创建订单'],
    expected_results: ['订单创建'],
  });
  const runDir = await makeRun(t, baselineDir, runCases);

  const { plan } = planIncrementalAutomation({ runDir, baselineDir });

  assert.deepEqual(plan['affected_case_ids'], ['TC-INC-5']);
  assert.deepEqual(plan['removed_code'], ['tests/order/test_tc_inc_3.py']);
  assert.ok((plan['items'] as Dict[]).some((item) => item['case_id'] === 'TC-INC-5'));
  assert.ok(!(plan['items'] as Dict[]).some((item) => item['case_id'] === 'TC-INC-3'));
  assert.equal((plan['summary'] as Dict)['removed_code'], 1);
});

test('no changes produces empty items and a no-op incremental scaffold', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runDir = await makeRun(t, baselineDir, clone(await loadBaselineCases()));

  const { plan } = planIncrementalAutomation({ runDir, baselineDir });
  assert.deepEqual(plan['items'], []);
  assert.deepEqual(plan['removed_code'], []);
  assert.equal((plan['preserved'] as Dict[]).length, 4);

  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  const beforeManifest = await loadJsonFile(manifestPath);
  const samplePath = join(
    runDir,
    'workspace',
    'code',
    'tests',
    'auth',
    'test_tc_inc_1.py',
  );
  const beforeSample = await readFile(samplePath, 'utf8');

  const result = scaffoldIncrementalAutomation({ runDir, baselineDir });
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.removed, []);

  const afterManifest = await loadJsonFile(manifestPath);
  assert.equal(afterManifest['content_hash'], beforeManifest['content_hash']);
  assert.deepEqual(afterManifest['artifacts'], beforeManifest['artifacts']);
  assert.equal(await readFile(samplePath, 'utf8'), beforeSample);
});

test('incremental scaffold updates affected code, preserves others, and removes code', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  patchCase(runCases, 'TC-INC-1', {
    title: '登录成功（更新）',
    steps: ['打开登录页', '提交新凭证'],
  });
  removeCase(runCases, 'TC-INC-3');
  addCase(runCases, {
    case_id: 'TC-INC-5',
    title: '新增订单',
    module: 'order',
    priority: 'P2',
    steps: ['创建订单'],
    expected_results: ['订单创建'],
  });
  const runDir = await makeRun(t, baselineDir, runCases);

  const codeRoot = join(runDir, 'workspace', 'code');
  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');

  // 自定义 conftest.py，验证增量流程保留已有内容与哈希。
  const conftestPath = join(codeRoot, 'conftest.py');
  const customConftest = '# custom conftest preserved by incremental scaffold\n';
  await writeFile(conftestPath, customConftest, 'utf8');
  const customizedManifest = await loadJsonFile(manifestPath);
  const conftestEntry = manifestEntry(customizedManifest, 'conftest.py');
  assert.ok(conftestEntry);
  conftestEntry['content_hash'] = sha256File(conftestPath);
  await writeJsonFile(manifestPath, customizedManifest);

  const beforeManifest = await loadJsonFile(manifestPath);
  const pathOf = (module: string, caseId: string): string =>
    join(
      codeRoot,
      'tests',
      module,
      `test_${caseId.toLowerCase().replace(/-/g, '_')}.py`,
    );
  const affectedPath = pathOf('auth', 'TC-INC-1');
  const addedPath = pathOf('order', 'TC-INC-5');
  const removedPath = pathOf('order', 'TC-INC-3');
  const preservedOrderPath = pathOf('order', 'TC-INC-2');
  const preservedAuthPath = pathOf('auth', 'TC-INC-4');

  const beforeAffected = await readFile(affectedPath, 'utf8');
  const beforePreservedOrder = await readFile(preservedOrderPath, 'utf8');
  const beforePreservedAuth = await readFile(preservedAuthPath, 'utf8');

  planIncrementalAutomation({ runDir, baselineDir });
  const first = scaffoldIncrementalAutomation({ runDir, baselineDir });

  // 受影响文件被重写，哈希随之更新。
  assert.ok(first.files.includes(affectedPath));
  assert.ok(first.files.includes(addedPath));
  assert.ok(!first.files.includes(conftestPath));
  assert.notEqual(await readFile(affectedPath, 'utf8'), beforeAffected);

  const afterManifest = await loadJsonFile(manifestPath);
  assert.equal(
    manifestEntry(afterManifest, 'tests/auth/test_tc_inc_1.py')?.['content_hash'],
    sha256File(affectedPath),
  );
  assert.ok(existsSync(addedPath));
  assert.equal(
    manifestEntry(afterManifest, 'tests/order/test_tc_inc_5.py')?.['content_hash'],
    sha256File(addedPath),
  );

  // 未受影响文件与哈希保持不变。
  for (const [path, relative] of [
    [preservedOrderPath, 'tests/order/test_tc_inc_2.py'],
    [preservedAuthPath, 'tests/auth/test_tc_inc_4.py'],
  ] as const) {
    assert.equal(
      manifestEntry(beforeManifest, relative)?.['content_hash'],
      manifestEntry(afterManifest, relative)?.['content_hash'],
    );
    assert.equal(
      await readFile(path, 'utf8'),
      relative.includes('inc_2') ? beforePreservedOrder : beforePreservedAuth,
    );
  }

  // 移除用例的代码被删除，清单条目消失。
  assert.deepEqual(first.removed, ['tests/order/test_tc_inc_3.py']);
  assert.ok(!existsSync(removedPath));
  assert.equal(manifestEntry(afterManifest, 'tests/order/test_tc_inc_3.py'), undefined);

  // conftest.py 内容与哈希保持自定义值。
  assert.equal(await readFile(conftestPath, 'utf8'), customConftest);
  assert.equal(
    manifestEntry(afterManifest, 'conftest.py')?.['content_hash'],
    sha256File(conftestPath),
  );

  // 清单 content_hash 使用 owning 口径（manifestContentHash），且重复运行稳定。
  assert.equal(afterManifest['content_hash'], manifestContentHash(afterManifest));

  const firstRunAffected = await readFile(affectedPath, 'utf8');
  const second = scaffoldIncrementalAutomation({ runDir, baselineDir });
  const secondManifest = await loadJsonFile(manifestPath);
  assert.equal(secondManifest['content_hash'], afterManifest['content_hash']);
  assert.deepEqual(secondManifest, afterManifest);
  assert.equal(await readFile(affectedPath, 'utf8'), firstRunAffected);
  assert.deepEqual(second.removed, first.removed);
});

test('incremental scaffold resets a copied approved manifest to draft', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  patchCase(runCases, 'TC-INC-1', {
    title: '登录成功（再次更新）',
    steps: ['打开登录页'],
  });
  const runDir = await makeRun(t, baselineDir, runCases);
  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');

  // 新运行从已批准基线复制清单；增量 scaffold 重写哈希后必须回到 draft，
  // 否则后续审批只是“再次批准已批准对象”，无法证明 draft → approved。
  const copied = await loadJsonFile(manifestPath);
  copied['status'] = 'approved';
  copied['quality_status'] = 'passed';
  await writeJsonFile(manifestPath, copied);

  planIncrementalAutomation({ runDir, baselineDir });
  scaffoldIncrementalAutomation({ runDir, baselineDir });

  const updated = await loadJsonFile(manifestPath);
  assert.equal(updated['status'], 'draft');
  assert.equal(updated['quality_status'], 'pending');
  assert.equal(
    updated['content_hash'],
    manifestContentHash(updated),
  );
});

test('preserved artifacts with a mismatched hash raise ValueError', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  patchCase(runCases, 'TC-INC-1', { title: '登录成功（更新）' });
  const runDir = await makeRun(t, baselineDir, runCases);

  planIncrementalAutomation({ runDir, baselineDir });

  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  const manifest = await loadJsonFile(manifestPath);
  const entry = manifestEntry(manifest, 'tests/order/test_tc_inc_2.py');
  assert.ok(entry);
  entry['content_hash'] =
    'sha256:0000000000000000000000000000000000000000000000000000000000000000';
  await writeJsonFile(manifestPath, manifest);

  assert.throws(
    () => scaffoldIncrementalAutomation({ runDir, baselineDir }),
    (error: unknown) =>
      error instanceof ValueError &&
      error.message ===
        'preserved code hash mismatch: tests/order/test_tc_inc_2.py',
  );
});

test('missing current manifest raises a ValueError', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runDir = await makeRun(t, baselineDir, clone(await loadBaselineCases()));

  planIncrementalAutomation({ runDir, baselineDir });
  await rm(join(runDir, 'artifacts', 'code-manifest.json'));

  assert.throws(
    () => scaffoldIncrementalAutomation({ runDir, baselineDir }),
    (error: unknown) =>
      error instanceof ValueError &&
      error.message ===
        'incremental scaffold requires an existing code-manifest.json',
  );
});

test('removed code outside codeRoot is refused', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  patchCase(runCases, 'TC-INC-1', { title: '登录成功（更新）' });
  const runDir = await makeRun(t, baselineDir, runCases);

  const { plan } = planIncrementalAutomation({ runDir, baselineDir });
  const planPath = join(
    runDir,
    'artifacts',
    'automation-plan-incremental-ir.json',
  );
  const tampered = { ...plan, removed_code: ['../escape.py'] };
  await writeJsonFile(planPath, tampered);

  assert.throws(
    () => scaffoldIncrementalAutomation({ runDir, baselineDir }),
    (error: unknown) =>
      error instanceof ValueError && /codeRoot/.test(error.message),
  );
  assert.ok(!existsSync(join(runDir, 'workspace', 'escape.py')));
});

test('fresh incremental run seeds preserved code and manifest from the baseline', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  patchCase(runCases, 'TC-INC-1', {
    title: '登录成功（再次更新）',
    steps: ['打开登录页'],
  });
  // 与 makeRun 不同：不复制 workspace 或 code-manifest，模拟真实的 fresh
  // init-run 增量运行，只依赖生产种子。
  const runDir = await makeTempDir(t, 'atd-inc-fresh-');
  await writeCaseIr(runDir, runCases);
  planAutomation({ runDir, projectId: PROJECT, taskId: TASK });

  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  assert.equal(existsSync(manifestPath), false, 'seed must happen in plan step');

  const { plan } = planIncrementalAutomation({ runDir, baselineDir });

  assert.deepEqual(plan['affected_case_ids'], ['TC-INC-1']);
  const seededManifest = await loadJsonFile(manifestPath);
  const baselineManifest = await loadJsonFile(
    join(baselineDir, 'artifacts', 'code-manifest.json'),
  );
  assert.equal(seededManifest['content_hash'], baselineManifest['content_hash']);

  const preserved = plan['preserved'] as Dict[];
  assert.deepEqual(
    preserved.map((entry) => entry['case_id']),
    ['TC-INC-2', 'TC-INC-3', 'TC-INC-4'],
  );
  for (const entry of preserved) {
    const artifact = String(entry['code_artifact']);
    const target = join(runDir, 'workspace', 'code', artifact);
    assert.ok(existsSync(target), `seeded preserved code missing: ${artifact}`);
    assert.equal(sha256File(target), entry['content_hash']);
    assert.equal(
      await readFile(target, 'utf8'),
      await readFile(join(baselineDir, 'workspace', 'code', artifact), 'utf8'),
    );
  }

  // 种子后的增量脚手架可以正常保留未受影响文件并重写受影响文件。
  const result = scaffoldIncrementalAutomation({ runDir, baselineDir });
  const affectedPath = join(
    runDir,
    'workspace',
    'code',
    'tests',
    'auth',
    'test_tc_inc_1.py',
  );
  assert.ok(result.files.includes(affectedPath));
  assert.equal(
    (await loadJsonFile(manifestPath))['status'],
    'draft',
    'scaffold 后清单回到 draft 等待生产审批',
  );
});

test('incremental plan validates against its schema', async (t) => {
  const { baselineDir } = await makeBaseline(t);
  const runCases = clone(await loadBaselineCases());
  patchCase(runCases, 'TC-INC-1', { title: '登录成功（更新）' });
  removeCase(runCases, 'TC-INC-3');
  addCase(runCases, {
    case_id: 'TC-INC-5',
    title: '新增订单',
    module: 'order',
    priority: 'P2',
    steps: ['创建订单'],
    expected_results: ['订单创建'],
  });
  const runDir = await makeRun(t, baselineDir, runCases);

  const { plan } = planIncrementalAutomation({ runDir, baselineDir });
  assert.deepEqual(validateArtifact(plan, SCHEMA_PATH, SCHEMAS), []);
});
