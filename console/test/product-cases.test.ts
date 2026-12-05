import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { HttpError } from '../src/errors.js';
import { listCases, parseCaseFile, readCase } from '../src/product/cases.js';
import { repoRoot, TOKEN } from './helpers.js';

function isInvalidPath(error: unknown): boolean {
  return error instanceof HttpError && error.code === 'invalid_path';
}

const V2 = `- case_code: TC_ORDER_001
  name: 订单金额最小值校验
  path: 订单/下单/金额校验
  case_type: 功能用例
  priority: Level1
  content:
    preconditions:
      - 用户已登录
    steps:
      - step: 输入金额 199.99
        expected: 提示最小金额为 200
    postconditions:
      - 订单状态为已创建
  test_point_ids: [TP-ORDER-001]
  requirement_ids: [REQ-ORDER-001]
  design_method: boundary-value
  tags: [smoke]
`;

test('parseCaseFile reads Case YAML v2 fields', () => {
  const parsed = parseCaseFile(
    '交易/订单退款',
    'cases/交易/订单退款/cases.yaml',
    V2,
  );
  assert.deepEqual(parsed.errors, []);
  const item = parsed.cases[0];
  assert.equal(item.id, 'TC_ORDER_001');
  assert.equal(item.caseCode, 'TC_ORDER_001');
  assert.equal(item.title, '订单金额最小值校验');
  assert.equal(item.modulePath, '订单/下单/金额校验');
  assert.deepEqual(item.preconditions, ['用户已登录']);
  assert.deepEqual(item.steps, [
    { action: '输入金额 199.99', expected: '提示最小金额为 200' },
  ]);
  assert.equal(item.legacy, false);
  assert.equal(item.file, 'cases/交易/订单退款/cases.yaml');
  assert.deepEqual(item.requirementIds, ['REQ-ORDER-001']);
  assert.deepEqual(item.testPointIds, ['TP-ORDER-001']);
  assert.equal(item.designMethod, 'boundary-value');
  assert.deepEqual(item.tags, ['smoke']);
  assert.equal(item.script, null);
});

test('parseCaseFile marks legacy and malformed YAML without throwing', () => {
  const legacy = parseCaseFile(
    '交易/订单退款',
    'cases/交易/订单退款/legacy.yaml',
    '- name: 旧用例\n  steps: [下单]\n  expected_results: [成功]\n',
  );
  assert.equal(legacy.cases[0].caseCode, null);
  assert.equal(legacy.cases[0].legacy, true);
  assert.deepEqual(legacy.cases[0].steps, [
    { action: '下单', expected: '成功' },
  ]);
  assert.equal(legacy.cases[0].id, 'cases/交易/订单退款/legacy.yaml#0');

  const broken = parseCaseFile(
    '交易/订单退款',
    'cases/交易/订单退款/broken.yaml',
    '- case_code: [',
  );
  assert.equal(broken.cases.length, 1);
  assert.equal(broken.cases[0].legacy, true);
  assert.ok(broken.errors.length > 0);
  assert.match(broken.errors[0], /broken\.yaml/);
});

test('parseCaseFile accepts multi-document and { cases } shapes', () => {
  const multi = parseCaseFile(
    '交易/订单退款',
    'cases/交易/订单退款/multi.yaml',
    '- case_code: TC-1\n  name: 甲\n  content: { steps: [] }\n---\n- case_code: TC-2\n  name: 乙\n  content: { steps: [] }\n',
  );
  assert.deepEqual(
    multi.cases.map((item) => item.id),
    ['TC-1', 'TC-2'],
  );

  const wrapped = parseCaseFile(
    '交易/订单退款',
    'cases/交易/订单退款/wrapped.yaml',
    'cases:\n  - case_code: TC-3\n    name: 丙\n    content: { steps: [] }\n',
  );
  assert.equal(wrapped.cases[0].id, 'TC-3');
});

test('listCases and readCase resolve Chinese requirement paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-cases-'));
  await mkdir(join(root, 'cases', '交易', '订单退款'), { recursive: true });
  const file = join(root, 'cases', '交易', '订单退款', 'cases.yaml');
  await writeFile(file, V2);
  const config = loadConfig({
    pluginRoot: repoRoot,
    productRoot: root,
    root: join(root, '.atd'),
    token: TOKEN,
  });

  const list = await listCases(config, '交易/订单退款');
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].id, 'TC_ORDER_001');
  assert.deepEqual(list.warnings, []);

  const all = await listCases(config);
  assert.equal(all.items.length, 1);

  const detail = await readCase(
    config,
    '交易/订单退款',
    'cases/交易/订单退款/cases.yaml',
    'TC_ORDER_001',
  );
  assert.equal(detail.requirement, '交易/订单退款');
  assert.equal(detail.raw, V2);

  await assert.rejects(
    () =>
      readCase(
        config,
        '交易/订单退款',
        'specs/交易/订单退款/design.md',
        'TC_ORDER_001',
      ),
    isInvalidPath,
  );
});

test('readCase rejects a directory named like a case file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-case-dir-'));
  await mkdir(join(root, 'cases', '交易', '订单退款', 'dir.yaml'), {
    recursive: true,
  });
  const config = loadConfig({
    pluginRoot: repoRoot,
    productRoot: root,
    root: join(root, '.atd'),
    token: TOKEN,
  });
  await assert.rejects(
    () =>
      readCase(
        config,
        '交易/订单退款',
        'cases/交易/订单退款/dir.yaml',
        'anything',
      ),
    isInvalidPath,
  );
});
