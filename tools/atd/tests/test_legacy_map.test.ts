import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { importCases } from '../case_import.js';
import { ValueError } from '../common.js';
import { mapLegacyCases } from '../legacy_map.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

const SCHEMAS = repoPath('schemas');

const LEGACY_CASE = `- case_code: TC_LEGACY_001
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

const LEGACY_CASE_WITH_METHOD = `- case_code: TC_LEGACY_002
  name: 已有设计方法的存量用例
  path: 存量/模块B
  case_type: 功能用例
  priority: Level2
  design_method: boundary-value
  content:
    steps:
      - step: 提交边界值
        expected: 返回 200
`;

const FULL_MAPPING = {
  cases: [
    {
      case_id: 'TC-LEGACY-001',
      requirement_ids: ['REQ-1'],
      test_point_ids: ['TP-1'],
      design_method: 'scenario',
      test_data: [{ account: 'vip-01' }],
    },
  ],
};

interface RunSetup {
  runDir: string;
  caseIrPath: string;
  importReportPath: string;
  mappingPath: string;
}

async function setupRun(
  t: { after: (fn: () => void | Promise<void>) => void },
  sourceYaml: string,
  mapping: unknown,
  mappingName = 'mapping.json',
): Promise<RunSetup> {
  const dir = await tempDir(t);
  const source = join(dir.path, 'cases.yaml');
  writeFileSync(source, sourceYaml, 'utf8');
  const runDir = join(dir.path, 'run');
  importCases({
    sourceRoot: source,
    runDir,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });
  const mappingPath = join(dir.path, mappingName);
  writeFileSync(
    mappingPath,
    mappingName.endsWith('.json')
      ? JSON.stringify(mapping, null, 2)
      : String(mapping),
    'utf8',
  );
  return {
    runDir,
    caseIrPath: join(runDir, 'artifacts', 'test-case-ir.json'),
    importReportPath: join(runDir, 'artifacts', 'import-report-ir.json'),
    mappingPath,
  };
}

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
}

function testCase(run: RunSetup, caseId: string): Record<string, any> {
  const ir = readJson(run.caseIrPath);
  const found = (ir['test_cases'] as Array<Record<string, any>>).find(
    (item) => item['case_id'] === caseId,
  );
  assert.ok(found, `缺少用例 ${caseId}`);
  return found as Record<string, any>;
}

test('dry-run computes a projected report without writing anything', async (t) => {
  const run = await setupRun(t, LEGACY_CASE, FULL_MAPPING);
  const beforeCases = readFileSync(run.caseIrPath, 'utf8');
  const beforeReport = readFileSync(run.importReportPath, 'utf8');

  const result = mapLegacyCases({
    runDir: run.runDir,
    mappingPath: run.mappingPath,
  });

  assert.equal(result.applied, false);
  assert.equal(result.publishEligible, true);
  assert.equal(existsSync(result.mappingReportPath), false);
  assert.equal(result.mappingReport['applied'], false);
  assert.equal(result.mappingReport['publish_eligible'], true);
  assert.equal(readFileSync(run.caseIrPath, 'utf8'), beforeCases);
  assert.equal(readFileSync(run.importReportPath, 'utf8'), beforeReport);

  // 原运行保持 legacy 状态：字段仍缺失，发布资格仍为 false。
  const legacy = testCase(run, 'TC-LEGACY-001');
  assert.ok(!('design_method' in legacy));
  assert.ok(!('requirement_ids' in legacy));
  assert.equal(readJson(run.importReportPath)['publish_eligible'], false);
});

test('apply fills missing fields, clears unresolved and enables publishing', async (t) => {
  const run = await setupRun(t, LEGACY_CASE, FULL_MAPPING);
  const result = mapLegacyCases({
    runDir: run.runDir,
    mappingPath: run.mappingPath,
    apply: true,
  });

  assert.equal(result.applied, true);
  assert.equal(result.publishEligible, true);
  assert.ok(existsSync(result.mappingReportPath));

  const legacy = testCase(run, 'TC-LEGACY-001');
  assert.deepEqual(legacy['requirement_ids'], ['REQ-1']);
  assert.deepEqual(legacy['test_point_ids'], ['TP-1']);
  assert.equal(legacy['design_method'], 'scenario');
  assert.deepEqual(legacy['test_data'], [{ account: 'vip-01' }]);
  assert.ok(!('unresolved_fields' in legacy));

  const ir = readJson(run.caseIrPath);
  assert.equal(ir['publish_eligible'], true);

  const report = readJson(run.importReportPath);
  assert.equal(report['publish_eligible'], true);
  assert.deepEqual(report['unresolved'], []);
  assert.equal(report['legacy_mapping']['status'], 'complete');
  assert.equal(report['legacy_mapping']['mapping_file'], run.mappingPath);
  assert.match(
    String(report['legacy_mapping']['mapping_hash']),
    /^sha256:[a-f0-9]{64}$/,
  );
  const files = report['files'] as Array<Record<string, any>>;
  assert.equal(files[0]['status'], 'mapped');
  assert.deepEqual(files[0]['unresolved_fields'], []);
  for (const field of [
    'requirement_ids',
    'test_point_ids',
    'design_method',
    'test_data',
  ]) {
    assert.ok((files[0]['mapped_fields'] as string[]).includes(field), field);
  }

  const mappingReport = readJson(result.mappingReportPath);
  assert.equal(mappingReport['artifact_type'], 'legacy_mapping_ir');
  assert.equal(mappingReport['created_by'], 'legacy-map');
  assert.equal(mappingReport['publish_eligible'], true);
  assert.equal(mappingReport['applied'], true);
  assert.deepEqual(mappingReport['summary'], {
    total_cases: 1,
    mapped: 1,
    partial: 0,
    unknown: 0,
  });
  assert.deepEqual(mappingReport['cases'], [
    {
      case_id: 'TC-LEGACY-001',
      applied_fields: [
        'requirement_ids',
        'test_point_ids',
        'design_method',
        'test_data',
      ],
      skipped_fields: [],
      remaining_unresolved: [],
    },
  ]);
  assert.match(String(mappingReport['content_hash']), /^sha256:[a-f0-9]{64}$/);
  assert.equal(
    mappingReport['content_hash'],
    result.mappingReport['content_hash'],
  );

  assert.deepEqual(
    validateArtifact(ir, join(SCHEMAS, 'test-case-ir.schema.json'), SCHEMAS),
    [],
  );
  assert.deepEqual(
    validateArtifact(
      report,
      join(SCHEMAS, 'import-report-ir.schema.json'),
      SCHEMAS,
    ),
    [],
  );
});

test('partial mapping keeps publish_eligible false and lists remaining fields', async (t) => {
  const run = await setupRun(t, LEGACY_CASE, {
    cases: [
      {
        case_id: 'TC-LEGACY-001',
        requirement_ids: ['REQ-1'],
        design_method: 'scenario',
      },
    ],
  });

  const result = mapLegacyCases({
    runDir: run.runDir,
    mappingPath: run.mappingPath,
    apply: true,
  });

  assert.equal(result.publishEligible, false);
  const legacy = testCase(run, 'TC-LEGACY-001');
  assert.deepEqual(legacy['unresolved_fields'], ['test_data', 'test_point_ids']);

  const report = readJson(run.importReportPath);
  assert.equal(report['publish_eligible'], false);
  assert.equal(report['legacy_mapping']['status'], 'partial');
  assert.deepEqual(
    (report['unresolved'] as Array<Record<string, any>>).map(
      (item) => `${item['case_id']}:${item['field']}`,
    ),
    ['TC-LEGACY-001:test_data', 'TC-LEGACY-001:test_point_ids'],
  );
  const files = report['files'] as Array<Record<string, any>>;
  assert.equal(files[0]['status'], 'unresolved');
  assert.ok(
    (files[0]['unresolved_fields'] as string[]).includes('test_data'),
  );

  const mappingReport = readJson(result.mappingReportPath);
  assert.deepEqual(mappingReport['summary'], {
    total_cases: 1,
    mapped: 0,
    partial: 1,
    unknown: 0,
  });
  assert.deepEqual(mappingReport['cases'][0]['remaining_unresolved'], [
    'test_data',
    'test_point_ids',
  ]);
});

test('unknown case_id is rejected before anything is written', async (t) => {
  const run = await setupRun(t, LEGACY_CASE, {
    cases: [{ case_id: 'TC-NOT-IN-RUN', requirement_ids: ['REQ-1'] }],
  });
  const beforeCases = readFileSync(run.caseIrPath, 'utf8');

  assert.throws(
    () =>
      mapLegacyCases({
        runDir: run.runDir,
        mappingPath: run.mappingPath,
        apply: true,
      }),
    (error: unknown) =>
      error instanceof ValueError &&
      /TC-NOT-IN-RUN/.test((error as Error).message),
  );
  assert.equal(readFileSync(run.caseIrPath, 'utf8'), beforeCases);
  assert.equal(existsSync(join(run.runDir, 'artifacts', 'legacy-mapping-ir.json')), false);
});

test('existing non-empty fields are not overwritten', async (t) => {
  const run = await setupRun(t, LEGACY_CASE_WITH_METHOD, {
    cases: [
      {
        case_id: 'TC-LEGACY-002',
        design_method: 'scenario',
        requirement_ids: ['REQ-2'],
        test_point_ids: ['TP-2'],
        test_data: [{ amount: 0 }],
      },
    ],
  });

  const result = mapLegacyCases({
    runDir: run.runDir,
    mappingPath: run.mappingPath,
    apply: true,
  });

  assert.equal(result.publishEligible, true);
  const legacy = testCase(run, 'TC-LEGACY-002');
  assert.equal(legacy['design_method'], 'boundary-value');
  assert.deepEqual(legacy['requirement_ids'], ['REQ-2']);

  const mappingReport = readJson(result.mappingReportPath);
  assert.deepEqual(mappingReport['cases'][0]['skipped_fields'], ['design_method']);
  assert.deepEqual(mappingReport['cases'][0]['applied_fields'], [
    'requirement_ids',
    'test_point_ids',
    'test_data',
  ]);
});

test('applying the same mapping twice is idempotent', async (t) => {
  const yamlMapping = `cases:
  - case_id: TC-LEGACY-001
    requirement_ids: [REQ-1]
    test_point_ids: [TP-1]
    design_method: scenario
    test_data:
      - account: vip-01
`;
  const run = await setupRun(t, LEGACY_CASE, yamlMapping, 'mapping.yaml');

  const first = mapLegacyCases({
    runDir: run.runDir,
    mappingPath: run.mappingPath,
    apply: true,
  });
  const firstCases = readJson(run.caseIrPath)['test_cases'];
  const firstIrHash = readJson(run.caseIrPath)['content_hash'];

  const second = mapLegacyCases({
    runDir: run.runDir,
    mappingPath: run.mappingPath,
    apply: true,
  });
  const secondCases = readJson(run.caseIrPath)['test_cases'];
  const secondIrHash = readJson(run.caseIrPath)['content_hash'];

  assert.equal(first.publishEligible, true);
  assert.equal(second.publishEligible, true);
  assert.deepEqual(secondCases, firstCases);
  assert.equal(secondIrHash, firstIrHash);
  assert.equal(second.mappingReport['applied'], true);
  const secondRows = second.mappingReport['cases'] as Array<Record<string, any>>;
  assert.deepEqual(secondRows[0]['applied_fields'], []);
  assert.deepEqual(secondRows[0]['skipped_fields'], [
    'requirement_ids',
    'test_point_ids',
    'design_method',
    'test_data',
  ]);
  assert.deepEqual(secondRows[0]['remaining_unresolved'], []);
});

test('legacy-mapping-ir validates against its schema', async (t) => {
  const run = await setupRun(t, LEGACY_CASE, FULL_MAPPING);
  const result = mapLegacyCases({
    runDir: run.runDir,
    mappingPath: run.mappingPath,
    apply: true,
  });
  const errors = validateArtifact(
    result.mappingReport,
    join(SCHEMAS, 'legacy-mapping-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
});
