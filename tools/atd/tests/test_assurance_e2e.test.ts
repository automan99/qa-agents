import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { readJson, runCli, tempDir } from './helpers.js';

const LEGACY_YAML = `case_code: TC_LEGACY_001
name: 存量用例
path: 存量/模块A
case_type: 功能用例
priority: Level3
content:
  preconditions:
    - 系统可用
  steps:
    - step: 执行操作
      expected: 操作成功
  postconditions:
    - 数据回滚
`;

test('plan → import → map → export → re-import end to end', async (t) => {
  const dir = await tempDir(t);
  const root = join(dir.path, '.atd');
  const doc = join(dir.path, 'prd.md');
  await writeFile(doc, '# 需求\n\n提交订单。\n', 'utf8');

  const planResult = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--doc',
    doc,
    '--root',
    root,
    '--automation',
    'full',
    '--json',
  ]);
  assert.equal(planResult.status, 0, planResult.stderr);
  const plan = JSON.parse(planResult.stdout) as Record<string, any>;
  assert.equal(plan['intent'], 'first-design');
  assert.deepEqual(
    (plan['steps'] as Array<Record<string, any>>).map((step) => step['kind']),
    ['first-design', 'automation'],
  );

  const initResult = await runCli([
    'init-run',
    '--root',
    root,
    '--project',
    'P1',
    '--run-id',
    'RUN-E2E',
    '--doc',
    doc,
  ]);
  assert.equal(initResult.status, 0, initResult.stderr);
  const runDir = initResult.stdout.trim();

  const source = join(dir.path, 'legacy.yaml');
  await writeFile(source, LEGACY_YAML, 'utf8');
  const importResult = await runCli([
    'import-cases',
    '--source',
    source,
    '--run-dir',
    runDir,
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(importResult.status, 0, importResult.stderr);
  const imported = JSON.parse(importResult.stdout) as Record<string, any>;
  assert.equal(imported['summary']['total'], 1);

  const mappingPath = join(dir.path, 'mapping.json');
  await writeFile(
    mappingPath,
    JSON.stringify({
      cases: [
        {
          case_id: 'TC-LEGACY-001',
          requirement_ids: ['REQ-1'],
          test_point_ids: ['TP-1'],
          design_method: 'scenario',
          test_data: [{ account: 'vip-01' }],
        },
      ],
    }),
    'utf8',
  );
  const mapResult = await runCli([
    'map-legacy-cases',
    '--run-dir',
    runDir,
    '--mapping',
    mappingPath,
    '--apply',
    '--json',
  ]);
  assert.equal(mapResult.status, 0, mapResult.stderr);
  const mapped = JSON.parse(mapResult.stdout) as Record<string, any>;
  assert.equal(mapped['publish_eligible'], true);

  const validateResult = await runCli(['validate', '--run-dir', runDir]);
  assert.equal(validateResult.status, 0, validateResult.stderr);

  const outDir = join(dir.path, 'exported');
  const exportResult = await runCli([
    'export-cases',
    '--ir',
    join(runDir, 'artifacts', 'test-case-ir.json'),
    '--out',
    outDir,
  ]);
  assert.equal(exportResult.status, 0, exportResult.stderr);

  const run2 = join(dir.path, 'run2');
  const reimportResult = await runCli([
    'import-cases',
    '--source',
    outDir,
    '--run-dir',
    run2,
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(reimportResult.status, 0, reimportResult.stderr);
  const reimported = (await readJson(
    join(run2, 'artifacts', 'test-case-ir.json'),
  )) as Record<string, any>;
  assert.deepEqual(
    (reimported['test_cases'] as Array<Record<string, any>>).map(
      (testCase) => testCase['case_id'],
    ),
    ['TC-LEGACY-001'],
  );
});

test('legacy mapping refuses unknown case ids', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const source = join(dir.path, 'legacy.yaml');
  await writeFile(source, LEGACY_YAML, 'utf8');
  const importResult = await runCli([
    'import-cases',
    '--source',
    source,
    '--run-dir',
    runDir,
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(importResult.status, 0, importResult.stderr);

  const mappingPath = join(dir.path, 'mapping.json');
  await writeFile(
    mappingPath,
    JSON.stringify({
      cases: [{ case_id: 'TC-DOES-NOT-EXIST', requirement_ids: ['REQ-1'] }],
    }),
    'utf8',
  );
  const result = await runCli([
    'map-legacy-cases',
    '--run-dir',
    runDir,
    '--mapping',
    mappingPath,
    '--json',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TC-DOES-NOT-EXIST/);
});
