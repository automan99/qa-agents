import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { sha256File } from '../common.js';
import { MockExecutionAdapter } from '../execution_mock.js';
import { checkExecutionGate, recordExecution } from '../execution_record.js';
import type {
  ExecutionPlanItem,
  RawExecutionResult,
} from '../execution_types.js';
import { validateArtifact } from '../validate.js';
import { readJson, repoPath, tempDir, writeJson } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'execution',
);
const SCHEMAS = repoPath('schemas');
const REPORT_SCHEMA = join(SCHEMAS, 'execution-report-ir.schema.json');

type AnyDict = Record<string, any>;

interface RunContext {
  runDir: string;
  plan: AnyDict;
}

async function makeRun(
  t: { after: (fn: () => void | Promise<void>) => void },
  options: { withManifest?: boolean } = {},
): Promise<RunContext> {
  const dir = await tempDir(t);
  const artifacts = join(dir.path, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(FIXTURES, 'automation-plan-ir.json'),
    join(artifacts, 'automation-plan-ir.json'),
  );
  if (options.withManifest !== false) {
    await copyFile(
      join(FIXTURES, 'code-manifest.json'),
      join(artifacts, 'code-manifest.json'),
    );
  }
  const plan = (await readJson(join(artifacts, 'automation-plan-ir.json'))) as AnyDict;
  return { runDir: dir.path, plan };
}

function itemsOf(plan: AnyDict): AnyDict[] {
  return plan['items'] as AnyDict[];
}

function executeMock(
  runDir: string,
  items: AnyDict[],
  mockResults?: Parameters<MockExecutionAdapter['execute']>[0]['mockResults'],
): RawExecutionResult {
  return new MockExecutionAdapter().execute({
    runDir,
    codeRoot: join(runDir, 'workspace', 'code'),
    plan: { items: items as unknown as ExecutionPlanItem[] },
    mockResults,
  });
}

function runOf(report: Record<string, unknown>): AnyDict {
  return (report['runs'] as AnyDict[])[0];
}

function resultsOf(report: Record<string, unknown>): AnyDict[] {
  return runOf(report)['results'] as AnyDict[];
}

test('all-pass mock report validates and covers every plan item', async (t) => {
  const { runDir, plan } = await makeRun(t);
  const items = itemsOf(plan);
  const { report, reportPath } = recordExecution({
    runDir,
    raw: executeMock(runDir, items),
  });

  assert.deepEqual(validateArtifact(report, REPORT_SCHEMA, SCHEMAS), []);
  assert.match(String(report['content_hash']), /^sha256:[a-f0-9]{64}$/);

  const results = resultsOf(report);
  assert.deepEqual(
    results.map((result) => result['case_id']),
    items.map((item) => item['case_id']),
  );
  for (const result of results) {
    assert.equal(result['status'], 'passed');
    assert.equal(result['classified_by'], 'tool_plane');
  }

  const stored = await readJson(reportPath);
  assert.deepEqual(stored, report);

  const gate = checkExecutionGate(runDir, { allowMock: true });
  assert.equal(gate.gate, 'E-G3');
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
  assert.deepEqual(gate.warnings, []);
});

test('missing result becomes blocked/other and E-G3 fails', async (t) => {
  const { runDir, plan } = await makeRun(t);
  const items = itemsOf(plan);
  const raw = executeMock(runDir, items.slice(0, 1));
  raw.results.push({
    case_id: 'TC-UNKNOWN',
    code_artifact: 'tests/unknown.py',
    status: 'passed',
    duration_ms: 3,
    failure_category: null,
    skip_reason: null,
    message: null,
    evidence: [],
    retry_of: null,
  });

  const { report } = recordExecution({ runDir, raw });
  const results = resultsOf(report);

  // 计划外的结果被排除，但留下可见警告。
  assert.equal(results.length, items.length);
  assert.ok(
    !results.some((result) => result['case_id'] === 'TC-UNKNOWN'),
  );
  assert.ok(
    (report['warnings'] as string[]).includes('unexpected_result: TC-UNKNOWN'),
  );

  const missing = results.find(
    (result) => result['case_id'] === 'TC-EXEC-002',
  );
  assert.deepEqual(missing, {
    case_id: 'TC-EXEC-002',
    code_artifact: 'tests/exec/test_tc_exec_002.py',
    status: 'blocked',
    duration_ms: 0,
    failure_category: 'other',
    skip_reason: null,
    message: 'missing_result',
    evidence: [],
    retry_of: null,
    classified_by: 'tool_plane',
  });

  const gate = checkExecutionGate(runDir, { allowMock: true });
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('blocked: TC-EXEC-002'));

  // 若报告真的缺少某条计划结果，门禁也能独立发现。
  const runs = report['runs'] as AnyDict[];
  runs[0]['results'] = results.filter(
    (result) => result['case_id'] !== 'TC-EXEC-002',
  );
  await writeJson(join(runDir, 'artifacts', 'execution-report-ir.json'), report);
  const missingGate = checkExecutionGate(runDir, { allowMock: true });
  assert.equal(missingGate.status, 'fail');
  assert.ok(missingGate.blockers.includes('missing_result: TC-EXEC-002'));
});

test('environment failure is classified and is a warning, not a blocker', async (t) => {
  const { runDir, plan } = await makeRun(t);
  const { report } = recordExecution({
    runDir,
    raw: executeMock(runDir, itemsOf(plan), [
      {
        case_id: 'TC-EXEC-001',
        status: 'failed',
        message: 'Connection refused by the host',
      },
    ]),
  });

  const failed = resultsOf(report).find(
    (result) => result['case_id'] === 'TC-EXEC-001',
  );
  assert.equal(failed?.['status'], 'failed');
  assert.equal(failed?.['failure_category'], 'environment');

  const gate = checkExecutionGate(runDir, { allowMock: true });
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
  assert.deepEqual(gate.warnings, ['environment_failure: TC-EXEC-001']);
});

test('failure without an environment marker is classified other and blocks', async (t) => {
  const { runDir, plan } = await makeRun(t);
  const { report } = recordExecution({
    runDir,
    raw: executeMock(runDir, itemsOf(plan), [
      {
        case_id: 'TC-EXEC-001',
        status: 'failed',
        message: 'expected 201, got 500',
      },
    ]),
  });

  const failed = resultsOf(report).find(
    (result) => result['case_id'] === 'TC-EXEC-001',
  );
  assert.equal(failed?.['failure_category'], 'other');

  const gate = checkExecutionGate(runDir, { allowMock: true });
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('unclassified_failure: TC-EXEC-001'));
});

test('skipped without a reason blocks; skipped with a reason does not', async (t) => {
  const { runDir, plan } = await makeRun(t);
  const { report } = recordExecution({
    runDir,
    raw: executeMock(runDir, itemsOf(plan), [
      { case_id: 'TC-EXEC-001', status: 'skipped' },
      {
        case_id: 'TC-EXEC-002',
        status: 'skipped',
        skip_reason: 'not supported on this platform',
      },
    ]),
  });

  const byId = new Map(
    resultsOf(report).map((result) => [result['case_id'], result]),
  );
  assert.equal(byId.get('TC-EXEC-001')?.['skip_reason'], null);
  assert.equal(
    byId.get('TC-EXEC-002')?.['skip_reason'],
    'not supported on this platform',
  );

  const gate = checkExecutionGate(runDir, { allowMock: true });
  assert.equal(gate.status, 'fail');
  assert.deepEqual(gate.blockers, ['missing_skip_reason: TC-EXEC-001']);
});

test('mock evidence requires conformance unless allowMock is true', async (t) => {
  const { runDir, plan } = await makeRun(t);
  recordExecution({ runDir, raw: executeMock(runDir, itemsOf(plan)) });

  const blocked = checkExecutionGate(runDir, { allowMock: false });
  assert.equal(blocked.status, 'fail');
  assert.deepEqual(blocked.blockers, ['mock_evidence_requires_conformance']);

  const allowed = checkExecutionGate(runDir, { allowMock: true });
  assert.equal(allowed.status, 'pass');
  assert.deepEqual(allowed.blockers, []);
});

test('code_manifest_hash matches the manifest and is null when missing', async (t) => {
  const withManifest = await makeRun(t);
  const first = recordExecution({
    runDir: withManifest.runDir,
    raw: executeMock(withManifest.runDir, itemsOf(withManifest.plan)),
  });
  const expected = sha256File(
    join(withManifest.runDir, 'artifacts', 'code-manifest.json'),
  );
  assert.equal(runOf(first.report)['code_manifest_hash'], expected);

  const withoutManifest = await makeRun(t, { withManifest: false });
  const second = recordExecution({
    runDir: withoutManifest.runDir,
    raw: executeMock(withoutManifest.runDir, itemsOf(withoutManifest.plan)),
  });
  assert.equal(runOf(second.report)['code_manifest_hash'], null);
  assert.ok(
    (second.report['warnings'] as string[]).includes('missing_code_manifest'),
  );
});

test('content_hash is stable across repeated records of the same raw result', async (t) => {
  const { runDir, plan } = await makeRun(t);
  const raw = executeMock(runDir, itemsOf(plan));

  const first = recordExecution({ runDir, raw }).report;
  const second = recordExecution({ runDir, raw }).report;

  assert.equal(first['content_hash'], second['content_hash']);
  assert.equal(runOf(first)['run_id'], runOf(second)['run_id']);
  assert.deepEqual(runOf(first), runOf(second));
});
