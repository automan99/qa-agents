import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { parse as parseYaml } from 'yaml';

import { isWithinDirectory, exportCases } from '../case_export.js';
import { importCases } from '../case_import.js';
import { repoPath, tempDir, writeJson } from './helpers.js';

const FIXTURES = repoPath('tools', 'atd', 'tests', 'fixtures', 'case-yaml');

function fixture(...parts: string[]): string {
  return join(FIXTURES, ...parts);
}

function readYaml(path: string): Record<string, unknown> {
  const parsed = parseYaml(readFileSync(path, 'utf8'));
  assert.ok(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed));
  return parsed as Record<string, unknown>;
}

function pairsFromIr(testCase: Record<string, unknown>): Array<[string, string]> {
  const details = testCase['step_details'] as
    | Array<Record<string, unknown>>
    | undefined;
  if (Array.isArray(details)) {
    return details.map((item) => [
      String(item['action'] ?? ''),
      String(item['expected'] ?? ''),
    ]);
  }
  const steps = (testCase['steps'] as string[]) ?? [];
  const expected = (testCase['expected_results'] as string[]) ?? [];
  return steps.map((step, index) => [step, expected[index] ?? '']);
}

function pairsFromYaml(document: Record<string, unknown>): Array<[string, string]> {
  const content = document['content'] as Record<string, unknown>;
  const steps = content['steps'] as Array<Record<string, unknown>>;
  return steps.map((item) => [
    String(item['step'] ?? ''),
    String(item['expected'] ?? ''),
  ]);
}

function findIrCase(
  ir: Record<string, unknown>,
  caseId: string,
): Record<string, unknown> {
  const found = (ir['test_cases'] as Array<Record<string, unknown>>).find(
    (item) => item['case_id'] === caseId,
  );
  assert.ok(found, `缺少用例 ${caseId}`);
  return found as Record<string, unknown>;
}

test('export writes Case YAML v2 files and preserves mapped fields', async (t) => {
  const run = await tempDir(t);
  const out = await tempDir(t);
  const imported = importCases({
    sourceRoot: fixture('valid', 'cases.yaml'),
    runDir: run.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });
  const exported = exportCases({
    irPath: imported.caseIrPath,
    outDir: out.path,
  });

  assert.equal(exported.files.length, 2);
  for (const file of exported.files) {
    assert.equal(existsSync(file), true);
    assert.match(file, /\.ya?ml$/);
    assert.equal(isWithinDirectory(out.path, file), true);
  }

  const orderPath = exported.files.find((file) => basename(file) === 'cases.yaml');
  assert.ok(orderPath);
  const order = readYaml(orderPath);
  assert.equal(order['case_code'], 'TC_ORDER_001');
  assert.equal(order['name'], '订单金额最小值校验');
  assert.equal(order['path'], '订单/下单/金额校验');
  assert.equal(order['case_type'], '功能用例');
  assert.equal(order['priority'], 'Level1');
  assert.deepEqual(pairsFromYaml(order), [
    ['输入金额 199.99', '提示最小金额为 200'],
    ['输入金额 200', '下单成功'],
  ]);
  assert.deepEqual((order['content'] as Record<string, unknown>)['preconditions'], [
    '用户已登录',
    '购物车非空',
  ]);
  assert.deepEqual((order['content'] as Record<string, unknown>)['postconditions'], [
    '订单状态为已创建',
  ]);
  assert.deepEqual(order['x-auto-keyword'], {
    ops: [{ keyword: 'order.create', args: ['amount'] }],
    chk: [{ keyword: 'order.assert_status', args: ['created'] }],
    data: [{ keyword: 'order.data.min_amount' }],
  });
  assert.equal(order['test_method'], '自动化测试');
  assert.deepEqual(order['tags'], ['金额校验', '功能', 'smoke', 'order']);
  assert.deepEqual(order['extension_fields'], {
    owner: 'qa-team',
    custom_tag: 'smoke',
    design_method: 'boundary-value',
    test_data: [{ amount: 199.99 }, { amount: 200 }],
    requirement_ids: ['REQ-ORDER-001'],
    test_point_ids: ['TP-ORDER-001'],
  });
  assert.equal(order['demand_id'], 'RQ-2026-001');

  // Case YAML v2 顶层不得出现 ATD 专有字段或 test_type。
  for (const forbidden of [
    'test_type',
    'design_method',
    'test_data',
    'requirement_ids',
    'test_point_ids',
  ]) {
    assert.ok(!(forbidden in order), `顶层不应出现 ${forbidden}`);
  }

  const payPath = exported.files.find((file) => basename(file) === 'TC-PAY-002.yaml');
  assert.ok(payPath);
  const pay = readYaml(payPath);
  assert.equal(pay['case_code'], 'TC_PAY_002');
  assert.equal(pay['case_type'], '性能用例');
  assert.equal(pay['priority'], 'Level2');
  assert.equal(pay['test_method'], '手工测试');
  assert.deepEqual(pay['tags'], ['超时', '性能']);
  assert.ok(!('test_type' in pay));

  const report = exported.report;
  assert.equal(report['format'], 'yaml');
  assert.equal(report['total'], 2);
  assert.equal(report['exported'], 2);
});

test('import → export → import preserves case ids and step pairs', async (t) => {
  const firstRun = await tempDir(t);
  const out = await tempDir(t);
  const secondRun = await tempDir(t);

  const first = importCases({
    sourceRoot: fixture('valid', 'cases.yaml'),
    runDir: firstRun.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });
  exportCases({ irPath: first.caseIrPath, outDir: out.path });
  const second = importCases({
    sourceRoot: out.path,
    runDir: secondRun.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const firstIds = (first.testCaseIr['test_cases'] as Array<Record<string, unknown>>)
    .map((item) => item['case_id'])
    .sort();
  const secondIds = (second.testCaseIr['test_cases'] as Array<Record<string, unknown>>)
    .map((item) => item['case_id'])
    .sort();
  assert.deepEqual(secondIds, firstIds);

  for (const caseId of firstIds) {
    const before = findIrCase(first.testCaseIr, String(caseId));
    const after = findIrCase(second.testCaseIr, String(caseId));
    assert.deepEqual(pairsFromIr(after), pairsFromIr(before));
    assert.equal(after['title'], before['title']);
    assert.equal(after['module'], before['module']);
    assert.equal(after['priority'], before['priority']);
    assert.equal(after['test_type'], before['test_type']);

    // ATD-native 字段经 extension_fields 往返后恢复回顶层。
    for (const field of [
      'design_method',
      'test_data',
      'requirement_ids',
      'test_point_ids',
    ]) {
      assert.deepEqual(after[field], before[field], `${field} 未恢复`);
      const extensions = after['extensions'];
      if (extensions !== undefined) {
        assert.ok(
          !(field in (extensions as Record<string, unknown>)),
          `${field} 不应在 extensions 中重复`,
        );
      }
    }
    assert.ok(
      after['unresolved_fields'] === undefined ||
        (after['unresolved_fields'] as string[]).length === 0,
    );
  }
});

test('ATD-native export round-trips ATD-only fields into top-level IR', async (t) => {
  const run = await tempDir(t);
  const out = await tempDir(t);
  const secondRun = await tempDir(t);
  const irPath = join(run.path, 'test-case-ir.json');
  const atdFields = {
    design_method: 'boundary-value',
    test_data: [{ amount: 1 }],
    requirement_ids: ['REQ-1'],
    test_point_ids: ['TP-1'],
    rule_ids: ['RULE-1'],
    risk_level: 'HIGH',
    objective: 'obj',
    environment: ['env'],
    pass_fail_criteria: ['pass'],
    coverage_obligation_ids: ['COB-1'],
    coverage_evidence: [{ obligation_id: 'COB-1' }],
    quality_self_check: { ok: true },
    inter_case_dependencies: ['TC-ATD-000'],
    intent_hash: 'intent-abc',
    coverage_dimensions: ['functional'],
    interface_refs: [{ operation_id: 'op-1' }],
    automation_disposition: 'auto',
  };
  await writeJson(irPath, {
    artifact_id: 'X-ATD',
    test_cases: [
      {
        case_id: 'TC-ATD-001',
        title: 'atd native',
        module: '模块',
        priority: 'P1',
        test_type: '功能',
        ...atdFields,
        extensions: { custom_note: 'keep-me' },
        preconditions: ['p'],
        steps: ['s'],
        expected_results: ['e'],
        source_refs: [{ path: 'atd.yaml' }],
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
    ],
  });

  const exported = exportCases({ irPath, outDir: out.path });
  const exportedDoc = readYaml(exported.files[0]);
  assert.ok(!('design_method' in exportedDoc));
  assert.ok(!('test_type' in exportedDoc));
  assert.deepEqual(exportedDoc['extension_fields'], {
    ...atdFields,
    custom_note: 'keep-me',
  });

  const reimported = importCases({
    sourceRoot: out.path,
    runDir: secondRun.path,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });
  const testCase = findIrCase(reimported.testCaseIr, 'TC-ATD-001');

  for (const [field, value] of Object.entries(atdFields)) {
    assert.deepEqual(testCase[field], value, `${field} 未恢复`);
  }
  assert.deepEqual(testCase['extensions'], { custom_note: 'keep-me' });
  assert.equal(testCase['test_method'], '自动化测试');
  assert.ok(!('unresolved_fields' in testCase));
  for (const field of Object.keys(atdFields)) {
    assert.ok(
      !(field in (testCase['extensions'] as Record<string, unknown>)),
      `${field} 不应在 extensions 中重复`,
    );
  }
});

test('export maps test_type/design_method to one of the five case types', async (t) => {
  const run = await tempDir(t);
  const out = await tempDir(t);
  const irPath = join(run.path, 'test-case-ir.json');
  const base = {
    title: 't',
    module: 'm',
    priority: 'P2',
    preconditions: [],
    steps: ['s'],
    expected_results: ['e'],
    version: 1,
    change_status: 'NEW',
    status: 'draft',
  };
  const makeCase = (caseId: string, extra: Record<string, unknown>) => ({
    ...base,
    case_id: caseId,
    source_refs: [{ path: `${caseId}.yaml` }],
    ...extra,
  });
  await writeJson(irPath, {
    artifact_id: 'X-CT',
    test_cases: [
      makeCase('TC-CT-BOUNDARY', { design_method: 'boundary-value' }),
      makeCase('TC-CT-PERF', { test_type: 'performance' }),
      makeCase('TC-CT-SEC', { design_method: 'security' }),
      makeCase('TC-CT-UNKNOWN', {
        test_type: 'mystery-cloud',
        design_method: 'weird',
      }),
      makeCase('TC-CT-LEGACY', {
        test_type: '功能',
        legacy_test_type: '安全性用例',
      }),
      makeCase('TC-CT-AUTO', {
        design_method: 'functional',
        automation_disposition: 'auto',
      }),
    ],
  });

  const exported = exportCases({ irPath, outDir: out.path });
  const docs = new Map<string, Record<string, unknown>>();
  for (const entry of exported.report['files'] as Array<Record<string, unknown>>) {
    docs.set(
      String(entry['case_id']),
      readYaml(join(out.path, String(entry['path']))),
    );
  }

  assert.equal(docs.get('TC-CT-BOUNDARY')?.['case_type'], '功能用例');
  assert.equal(docs.get('TC-CT-PERF')?.['case_type'], '性能用例');
  assert.equal(docs.get('TC-CT-SEC')?.['case_type'], '安全性用例');
  assert.equal(docs.get('TC-CT-UNKNOWN')?.['case_type'], '功能用例');
  assert.equal(docs.get('TC-CT-LEGACY')?.['case_type'], '安全性用例');
  assert.equal(docs.get('TC-CT-AUTO')?.['test_method'], '自动化测试');

  for (const doc of docs.values()) {
    assert.ok(
      ['功能用例', '性能用例', '可靠性用例', '兼容性用例', '安全性用例'].includes(
        String(doc['case_type']),
      ),
    );
    assert.ok(!('test_type' in doc));
  }

  const warnings = exported.report['warnings'] as string[];
  assert.ok(warnings.some((warning) => warning.includes('TC-CT-UNKNOWN')));
});

test('export maps ATD priorities to BVT/Level1..3 and never emits Level4', async (t) => {
  const run = await tempDir(t);
  const out = await tempDir(t);
  const irPath = join(run.path, 'test-case-ir.json');
  const base = {
    title: 't',
    module: 'm',
    test_type: '功能',
    preconditions: [],
    steps: ['s'],
    expected_results: ['e'],
    version: 1,
    change_status: 'NEW',
    status: 'draft',
  };
  const makeCase = (caseId: string, extra: Record<string, unknown>) => ({
    ...base,
    case_id: caseId,
    source_refs: [{ path: `${caseId}.yaml` }],
    ...extra,
  });
  await writeJson(irPath, {
    artifact_id: 'X-PRIO',
    test_cases: [
      makeCase('TC-P0', { priority: 'P0' }),
      makeCase('TC-P1', { priority: 'P1' }),
      makeCase('TC-P2', { priority: 'P2' }),
      makeCase('TC-P3', { priority: 'P3' }),
      makeCase('TC-LEGACY-L4', { priority: 'P3', legacy_priority: 'Level4' }),
    ],
  });

  const exported = exportCases({ irPath, outDir: out.path });
  const priorities = new Map<string, string>();
  for (const entry of exported.report['files'] as Array<Record<string, unknown>>) {
    const doc = readYaml(join(out.path, String(entry['path'])));
    priorities.set(String(entry['case_id']), String(doc['priority']));
  }

  assert.equal(priorities.get('TC-P0'), 'BVT');
  assert.equal(priorities.get('TC-P1'), 'Level1');
  assert.equal(priorities.get('TC-P2'), 'Level2');
  assert.equal(priorities.get('TC-P3'), 'Level3');
  assert.equal(priorities.get('TC-LEGACY-L4'), 'Level3');
  for (const priority of priorities.values()) {
    assert.notEqual(priority, 'Level4');
    assert.ok(['BVT', 'Level1', 'Level2', 'Level3'].includes(priority));
  }
  const warnings = exported.report['warnings'] as string[];
  assert.ok(warnings.some((warning) => warning.includes('Level4')));
});

test('export rejects unsafe source paths and keeps files inside outDir', async (t) => {
  const run = await tempDir(t);
  const out = await tempDir(t);
  const irPath = join(run.path, 'test-case-ir.json');
  await writeJson(irPath, {
    artifact_id: 'X-1',
    artifact_type: 'test_case_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ path: '../evil.yaml' }],
    created_by: 'test',
    created_at: '2026-12-05T00:00:00Z',
    version: 1,
    content_hash: 'sha256:' + 'a'.repeat(64),
    status: 'draft',
    quality_status: 'pending',
    test_cases: [
      {
        case_id: 'TC-X-1',
        title: 'unsafe',
        module: 'm',
        priority: 'P0',
        test_type: '功能',
        preconditions: [],
        steps: ['step'],
        expected_results: ['expected'],
        source_refs: [{ source: 'case-yaml-v2', path: '../evil.yaml' }],
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
    ],
  });

  const exported = exportCases({ irPath, outDir: out.path });
  assert.equal(exported.files.length, 1);
  assert.equal(basename(exported.files[0]), 'TC-X-1.yaml');
  assert.equal(isWithinDirectory(out.path, exported.files[0]), true);
  assert.equal(existsSync(join(out.path, 'evil.yaml')), false);
});

test('export supports absolute-path fallback and rejects empty IR', async (t) => {
  const run = await tempDir(t);
  const out = await tempDir(t);
  const irPath = join(run.path, 'test-case-ir.json');
  await writeJson(irPath, {
    artifact_id: 'X-2',
    test_cases: [
      {
        case_id: 'TC-X-2',
        title: 'absolute',
        module: 'm',
        priority: 'P1',
        test_type: '性能',
        source_refs: [{ path: '/tmp/absolute.yaml' }],
        steps: ['s'],
        expected_results: ['e'],
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
    ],
  });
  const exported = exportCases({ irPath, outDir: out.path });
  assert.equal(basename(exported.files[0]), 'TC-X-2.yaml');
  assert.equal(isWithinDirectory(out.path, exported.files[0]), true);

  const emptyIr = join(run.path, 'empty-ir.json');
  await writeJson(emptyIr, { test_cases: [] });
  assert.throws(
    () => exportCases({ irPath: emptyIr, outDir: out.path }),
    (error: unknown) =>
      error instanceof Error && error.name === 'ValueError',
  );
});
