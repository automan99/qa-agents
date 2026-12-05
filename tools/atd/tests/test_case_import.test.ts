import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { importCases } from '../case_import.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

const FIXTURES = repoPath('tools', 'atd', 'tests', 'fixtures', 'case-yaml');
const SCHEMAS = repoPath('schemas');

function fixture(...parts: string[]): string {
  return join(FIXTURES, ...parts);
}

function validate(data: unknown, schemaName: string): string[] {
  return validateArtifact(data, join(SCHEMAS, schemaName), SCHEMAS);
}

function cases(ir: Record<string, unknown>): Array<Record<string, unknown>> {
  return ir['test_cases'] as Array<Record<string, unknown>>;
}

function findCase(
  ir: Record<string, unknown>,
  caseId: string,
): Record<string, unknown> {
  const found = cases(ir).find((item) => item['case_id'] === caseId);
  assert.ok(found, `缺少用例 ${caseId}`);
  return found as Record<string, unknown>;
}

function withoutTimestamp(value: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  delete copy['created_at'];
  return copy;
}

test('valid YAML list imports with mapping and normalization', async (t) => {
  const run = await tempDir(t);
  const result = importCases({
    sourceRoot: fixture('valid', 'cases.yaml'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const ir = result.testCaseIr;
  assert.equal(ir['artifact_type'], 'test_case_ir');
  assert.equal(ir['schema_version'], '2.0');
  assert.equal(ir['project_id'], 'PROJ-1');
  assert.equal(ir['task_id'], 'TASK-1');
  assert.equal(ir['import_profile'], 'legacy-yaml');
  assert.equal(ir['publish_eligible'], false);
  assert.match(String(ir['artifact_id']), /^TCIR-[a-f0-9]{12}$/);
  assert.match(String(ir['content_hash']), /^sha256:[a-f0-9]{64}$/);
  assert.equal(cases(ir).length, 2);

  const order = findCase(ir, 'TC-ORDER-001');
  assert.equal(order['title'], '订单金额最小值校验');
  assert.equal(order['module'], '金额校验');
  assert.equal(order['test_type'], '功能');
  assert.equal(order['priority'], 'P1');
  assert.equal(order['legacy_case_code'], 'TC_ORDER_001');
  assert.equal(order['legacy_priority'], 'Level1');
  assert.equal(order['legacy_test_type'], '功能用例');
  assert.equal(order['source_format'], 'case-yaml-v2');
  assert.equal(order['version'], 1);
  assert.equal(order['change_status'], 'NEW');
  assert.equal(order['status'], 'draft');
  assert.deepEqual(order['preconditions'], ['用户已登录', '购物车非空']);
  assert.deepEqual(order['steps'], ['输入金额 199.99', '输入金额 200']);
  assert.deepEqual(order['expected_results'], [
    '提示最小金额为 200',
    '下单成功',
  ]);
  assert.deepEqual(order['step_details'], [
    {
      index: 1,
      action: '输入金额 199.99',
      expected: '提示最小金额为 200',
    },
    { index: 2, action: '输入金额 200', expected: '下单成功' },
  ]);
  assert.deepEqual(order['automation_bindings'], {
    ops: [{ keyword: 'order.create', args: ['amount'] }],
    chk: [{ keyword: 'order.assert_status', args: ['created'] }],
    data: [{ keyword: 'order.data.min_amount' }],
  });
  assert.deepEqual(order['extensions'], {
    owner: 'qa-team',
    custom_tag: 'smoke',
  });
  assert.equal(order['legacy_demand_id'], 'RQ-2026-001');
  assert.deepEqual(order['tags'], ['smoke', 'order']);
  assert.equal(order['design_method'], 'boundary-value');
  assert.deepEqual(order['requirement_ids'], ['REQ-ORDER-001']);
  assert.deepEqual(order['test_point_ids'], ['TP-ORDER-001']);
  assert.deepEqual(order['test_data'], [{ amount: 199.99 }, { amount: 200 }]);
  assert.deepEqual(order['postconditions'], ['订单状态为已创建']);
  assert.ok(!('ref' in order), '运行时字段 ref 不应导入');

  const refs = order['source_refs'] as Array<Record<string, unknown>>;
  assert.equal(refs.length, 1);
  assert.equal(refs[0]['source'], 'case-yaml-v2');
  assert.equal(refs[0]['path'], 'cases.yaml');
  assert.equal(refs[0]['case_path'], '订单/下单/金额校验');
  assert.match(String(refs[0]['sha256']), /^sha256:[a-f0-9]{64}$/);

  const pay = findCase(ir, 'TC-PAY-002');
  assert.equal(pay['test_type'], '性能');
  assert.equal(pay['priority'], 'P2');
  assert.equal(pay['module'], '超时');
  assert.ok(!('postconditions' in pay), '空 postconditions 不写入 IR');

  const report = result.importReport;
  assert.equal(report['artifact_type'], 'import_report_ir');
  assert.equal(report['profile'], 'legacy-yaml');
  assert.equal(report['publish_eligible'], false);
  const summary = report['summary'] as Record<string, number>;
  assert.equal(summary['total'], 2);
  assert.equal(summary['mapped'], 2);
  assert.equal(summary['defaulted'], 0);
  assert.equal(summary['unresolved'], 0);
  assert.equal(summary['ambiguous'], 0);
  assert.equal(summary['skipped'], 0);

  const files = report['files'] as Array<Record<string, unknown>>;
  const orderEntry = files.find((entry) => entry['case_id'] === 'TC-ORDER-001');
  assert.ok(orderEntry);
  assert.equal(orderEntry['status'], 'mapped');
  assert.ok((orderEntry['mapped_fields'] as string[]).includes('title'));
  assert.ok((orderEntry['defaulted_fields'] as string[]).includes('version'));
  assert.ok((orderEntry['defaulted_fields'] as string[]).includes('status'));
  assert.deepEqual(orderEntry['skipped_fields'], ['status', 'ref']);
  assert.deepEqual(orderEntry['unresolved_fields'], []);
  assert.deepEqual(report['unresolved'], []);

  assert.deepEqual(validate(ir, 'test-case-ir.schema.json'), []);
  assert.deepEqual(validate(report, 'import-report-ir.schema.json'), []);
});

test('legacy YAML without semantic fields imports as unresolved, not fabricated', async (t) => {
  const run = await tempDir(t);
  const result = importCases({
    sourceRoot: fixture('legacy', 'missing-ids.yaml'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const legacy = findCase(result.testCaseIr, 'TC-LEGACY-001');
  assert.equal(legacy['import_profile'], 'legacy-yaml');
  assert.equal(legacy['priority'], 'P3');
  assert.deepEqual(legacy['unresolved_fields'], [
    'design_method',
    'test_data',
    'requirement_ids',
    'test_point_ids',
  ]);
  assert.ok(!('design_method' in legacy));
  assert.ok(!('test_data' in legacy));
  assert.ok(!('requirement_ids' in legacy));
  assert.ok(!('test_point_ids' in legacy));
  assert.ok(!('extensions' in legacy), '无 extension_fields 时不应产生 extensions');

  const report = result.importReport;
  assert.equal(report['publish_eligible'], false);
  const summary = report['summary'] as Record<string, number>;
  assert.equal(summary['mapped'], 1);
  assert.equal(summary['unresolved'], 1);
  const unresolved = report['unresolved'] as Array<Record<string, unknown>>;
  assert.deepEqual(
    unresolved.map((item) => `${item['case_id']}:${item['field']}:${item['reason']}`),
    [
      'TC-LEGACY-001:design_method:not_in_source',
      'TC-LEGACY-001:requirement_ids:not_in_source',
      'TC-LEGACY-001:test_data:not_in_source',
      'TC-LEGACY-001:test_point_ids:not_in_source',
    ],
  );

  const files = report['files'] as Array<Record<string, unknown>>;
  assert.equal(files[0]['status'], 'unresolved');

  // legacy profile 下 schema 必须接受缺失字段，且仍保持 envelope 校验。
  assert.deepEqual(validate(result.testCaseIr, 'test-case-ir.schema.json'), []);
  assert.deepEqual(validate(report, 'import-report-ir.schema.json'), []);
});

test('summary counts include ambiguous and skipped entries', async (t) => {
  const run = await tempDir(t);
  const result = importCases({
    sourceRoot: fixture('malformed'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const report = result.importReport;
  const summary = report['summary'] as Record<string, number>;
  assert.equal(summary['mapped'], 1);
  assert.equal(summary['unresolved'], 1);
  assert.equal(summary['ambiguous'], 1);
  assert.equal(summary['skipped'], 1);
  assert.equal(summary['total'], summary['mapped'] + summary['ambiguous']);

  const files = report['files'] as Array<Record<string, unknown>>;
  assert.ok(files.some((entry) => entry['status'] === 'ambiguous'));
  assert.ok(files.some((entry) => entry['status'] === 'skipped'));

  assert.deepEqual(validate(result.testCaseIr, 'test-case-ir.schema.json'), []);
  assert.deepEqual(validate(report, 'import-report-ir.schema.json'), []);
});

test('malformed case is ambiguous without aborting the import', async (t) => {
  const run = await tempDir(t);
  const result = importCases({
    sourceRoot: fixture('malformed'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const ids = cases(result.testCaseIr).map((item) => item['case_id']);
  assert.deepEqual(ids, ['TC-MIXED-OK-001']);

  const files = result.importReport['files'] as Array<Record<string, unknown>>;
  const ambiguous = files.find((entry) => entry['status'] === 'ambiguous');
  assert.ok(ambiguous);
  assert.equal(ambiguous['case_id'], 'TC-MIXED-BAD-001');
  assert.ok(
    (ambiguous['warnings'] as string[]).some((warning) =>
      warning.includes('content.steps'),
    ),
  );
});

test('directory with both YAML and JSON case sources throws E_DUAL_SOURCE', async (t) => {
  const run = await tempDir(t);
  assert.throws(
    () =>
      importCases({
        sourceRoot: fixture('dual-source'),
        runDir: run.path,
        projectId: 'PROJ-1',
        taskId: 'TASK-1',
      }),
    (error: unknown) =>
      error instanceof Error &&
      (error as Error & { code?: string }).code === 'E_DUAL_SOURCE',
  );
});

test('dryRun computes artifacts without writing them', async (t) => {
  const run = await tempDir(t);
  const result = importCases({
    sourceRoot: fixture('valid', 'cases.yaml'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
    dryRun: true,
  });
  assert.equal(existsSync(result.caseIrPath), false);
  assert.equal(existsSync(result.importReportPath), false);
  assert.equal(cases(result.testCaseIr).length, 2);
});

test('importing the same source twice is deterministic', async (t) => {
  const runA = await tempDir(t);
  const runB = await tempDir(t);
  const options = {
    sourceRoot: fixture('valid', 'cases.yaml'),
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  };
  const a = importCases({ ...options, runDir: runA.path });
  const b = importCases({ ...options, runDir: runB.path });

  assert.deepEqual(
    cases(a.testCaseIr).map((item) => item['case_id']),
    cases(b.testCaseIr).map((item) => item['case_id']),
  );
  assert.equal(a.testCaseIr['artifact_id'], b.testCaseIr['artifact_id']);
  assert.equal(a.testCaseIr['content_hash'], b.testCaseIr['content_hash']);
  assert.equal(a.importReport['import_id'], b.importReport['import_id']);
  assert.equal(a.importReport['content_hash'], b.importReport['content_hash']);
  assert.deepEqual(withoutTimestamp(a.testCaseIr), withoutTimestamp(b.testCaseIr));
  assert.deepEqual(
    withoutTimestamp(a.importReport),
    withoutTimestamp(b.importReport),
  );
});

test('priority vocabulary maps BVT and Level1..3, tolerates Level4', async (t) => {
  const run = await tempDir(t);
  const result = importCases({
    sourceRoot: fixture('priority', 'cases.yaml'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const byId = new Map(
    cases(result.testCaseIr).map((item) => [item['case_id'], item]),
  );
  assert.equal(byId.get('TC-PRIO-BVT')?.['priority'], 'P0');
  assert.equal(byId.get('TC-PRIO-L1')?.['priority'], 'P1');
  assert.equal(byId.get('TC-PRIO-L2')?.['priority'], 'P2');
  assert.equal(byId.get('TC-PRIO-L3')?.['priority'], 'P3');
  assert.equal(byId.get('TC-PRIO-L4')?.['priority'], 'P3');
  assert.equal(byId.get('TC-PRIO-L4')?.['legacy_priority'], 'Level4');

  const files = result.importReport['files'] as Array<Record<string, unknown>>;
  const level4 = files.find((entry) => entry['case_id'] === 'TC-PRIO-L4');
  assert.ok(level4);
  assert.ok(
    (level4['warnings'] as string[]).some((warning) =>
      warning.includes('Level4'),
    ),
  );
  assert.deepEqual(validate(result.testCaseIr, 'test-case-ir.schema.json'), []);
});

test('unknown case_type warns but does not crash the import', async (t) => {
  const run = await tempDir(t);
  const result = importCases({
    sourceRoot: fixture('types', 'cases.yaml'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const unknown = findCase(result.testCaseIr, 'TC-TYPE-UNKNOWN-001');
  assert.equal(unknown['test_type'], '冒烟用例');
  assert.equal(unknown['legacy_test_type'], '冒烟用例');

  const files = result.importReport['files'] as Array<Record<string, unknown>>;
  assert.ok(
    (files[0]['warnings'] as string[]).some((warning) =>
      warning.includes('未知 case_type'),
    ),
  );
  assert.deepEqual(validate(result.testCaseIr, 'test-case-ir.schema.json'), []);
});

test('restores ATD-only keys from extension_fields unless top-level wins', async (t) => {
  const source = await tempDir(t);
  const run = await tempDir(t);
  await writeFile(
    join(source.path, 'cases.yaml'),
    [
      '- case_code: TC_RESTORE_001',
      '  name: 恢复字段',
      '  path: 往返/恢复',
      '  case_type: 功能用例',
      '  priority: Level1',
      '  content:',
      '    preconditions:',
      '      - 系统可用',
      '    steps:',
      '      - step: 执行',
      '        expected: 成功',
      '  extension_fields:',
      '    design_method: boundary-value',
      '    test_data:',
      '      - amount: 1',
      '    requirement_ids:',
      '      - REQ-RESTORE-1',
      '    test_point_ids:',
      '      - TP-RESTORE-1',
      '    custom_note: keep-me',
      '- case_code: TC_EXPLICIT_001',
      '  name: 显式优先',
      '  path: 往返/显式',
      '  case_type: 功能用例',
      '  priority: Level1',
      '  design_method: scenario',
      '  content:',
      '    steps:',
      '      - step: 执行',
      '        expected: 成功',
      '  extension_fields:',
      '    design_method: boundary-value',
      '    custom_note: also-kept',
      '',
    ].join('\n'),
    'utf8',
  );

  const result = importCases({
    sourceRoot: source.path,
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const restored = findCase(result.testCaseIr, 'TC-RESTORE-001');
  assert.equal(restored['design_method'], 'boundary-value');
  assert.deepEqual(restored['test_data'], [{ amount: 1 }]);
  assert.deepEqual(restored['requirement_ids'], ['REQ-RESTORE-1']);
  assert.deepEqual(restored['test_point_ids'], ['TP-RESTORE-1']);
  assert.deepEqual(restored['extensions'], { custom_note: 'keep-me' });
  assert.ok(!('unresolved_fields' in restored));
  for (const field of [
    'design_method',
    'test_data',
    'requirement_ids',
    'test_point_ids',
  ]) {
    assert.ok(
      !(field in (restored['extensions'] as Record<string, unknown>)),
      `${field} 不应在 extensions 中重复`,
    );
  }

  const explicit = findCase(result.testCaseIr, 'TC-EXPLICIT-001');
  assert.equal(explicit['design_method'], 'scenario');
  assert.deepEqual(explicit['extensions'], {
    design_method: 'boundary-value',
    custom_note: 'also-kept',
  });
  assert.ok(
    !((explicit['unresolved_fields'] as string[] | undefined) ?? []).includes(
      'design_method',
    ),
  );

  assert.deepEqual(validate(result.testCaseIr, 'test-case-ir.schema.json'), []);
});

test('missing source path throws an ENOENT-style error', async (t) => {
  const run = await tempDir(t);
  assert.throws(
    () =>
      importCases({
        sourceRoot: fixture('does-not-exist'),
        runDir: run.path,
        projectId: 'PROJ-1',
      }),
    (error: unknown) =>
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === 'ENOENT',
  );
});
