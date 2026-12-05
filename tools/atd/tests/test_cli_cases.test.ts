import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { readJson, runCli, tempDir } from './helpers.js';

const SOURCE_YAML = `- case_code: TC_ORDER_001
  name: 创建订单
  path: 交易/订单/创建
  case_type: 功能用例
  priority: Level1
  content:
    preconditions:
      - 账号已登录
    steps:
      - step: 提交订单
        expected: 返回 201
    postconditions:
      - 取消订单
  x-auto-keyword:
    steps:
      - "1. OPS-01"
`;

async function writeSource(dir: string): Promise<string> {
  const source = join(dir, 'cases.yaml');
  await writeFile(source, SOURCE_YAML, 'utf8');
  return source;
}

test('import-cases writes test-case-ir and import-report-ir', async (t) => {
  const dir = await tempDir(t);
  const source = await writeSource(dir.path);
  const runDir = join(dir.path, 'run');
  const result = await runCli([
    'import-cases',
    '--source',
    source,
    '--run-dir',
    runDir,
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as Record<string, any>;
  const caseIrPath = String(output['case_ir']);
  const reportPath = String(output['import_report']);
  assert.ok(existsSync(caseIrPath));
  assert.ok(existsSync(reportPath));
  assert.equal(output['summary']['total'], 1);

  const caseIr = (await readJson(caseIrPath)) as Record<string, any>;
  const testCase = (caseIr['test_cases'] as Array<Record<string, any>>)[0];
  assert.equal(testCase['case_id'], 'TC-ORDER-001');
  assert.equal(testCase['priority'], 'P1');
  assert.equal(testCase['legacy_case_code'], 'TC_ORDER_001');
  assert.deepEqual(testCase['automation_bindings'], { steps: ['1. OPS-01'] });

  const validation = await runCli(['validate', '--artifact', reportPath]);
  assert.equal(validation.status, 0, validation.stderr);
});

test('import-cases dry-run does not write artifacts', async (t) => {
  const dir = await tempDir(t);
  const source = await writeSource(dir.path);
  const runDir = join(dir.path, 'run');
  const result = await runCli([
    'import-cases',
    '--source',
    source,
    '--run-dir',
    runDir,
    '--project',
    'P1',
    '--dry-run',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(runDir, 'artifacts', 'test-case-ir.json')), false);
});

test('export-cases writes Case YAML v2 from the IR', async (t) => {
  const dir = await tempDir(t);
  const source = await writeSource(dir.path);
  const runDir = join(dir.path, 'run');
  const imported = await runCli([
    'import-cases',
    '--source',
    source,
    '--run-dir',
    runDir,
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(imported.status, 0, imported.stderr);
  const caseIrPath = join(runDir, 'artifacts', 'test-case-ir.json');
  const outDir = join(dir.path, 'exported');
  const exported = await runCli([
    'export-cases',
    '--ir',
    caseIrPath,
    '--out',
    outDir,
  ]);
  assert.equal(exported.status, 0, exported.stderr);
  const files = await readdir(outDir);
  assert.equal(files.length, 1);
  const text = await readFile(join(outDir, files[0] as string), 'utf8');
  assert.match(text, /case_code: TC_ORDER_001/);
  assert.match(text, /提交订单/);
});

test('import-cases rejects dual source', async (t) => {
  const dir = await tempDir(t);
  const sourceDir = join(dir.path, 'source');
  await writeFile(join(dir.path, 'placeholder'), '', 'utf8');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(sourceDir, { recursive: true });
  await writeFile(join(sourceDir, 'cases.yaml'), SOURCE_YAML, 'utf8');
  await writeFile(
    join(sourceDir, 'cases.json'),
    JSON.stringify([
      {
        case_code: 'TC_DUAL_JSON_001',
        name: 'JSON 来源用例',
        path: '双源/JSON',
        case_type: '功能用例',
        priority: 'Level1',
        content: { steps: [{ step: '执行', expected: '成功' }] },
      },
    ]),
    'utf8',
  );
  const result = await runCli([
    'import-cases',
    '--source',
    sourceDir,
    '--run-dir',
    join(dir.path, 'run'),
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /E_DUAL_SOURCE|dual/i);
});
