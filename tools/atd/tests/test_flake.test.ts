import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { analyzeExecutionFlakes } from '../flake.js';
import { validateArtifact } from '../validate.js';
import { repoPath, writeJson } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'flake',
);
const SCHEMAS = repoPath('schemas');
const FLAKE_SCHEMA = join(SCHEMAS, 'flake-report-ir.schema.json');

type AnyDict = Record<string, any>;

const CODE_A = 'sha256:' + 'a'.repeat(64);
const CODE_B = 'sha256:' + 'b'.repeat(64);
const ENV_A = 'sha256:' + 'e'.repeat(64);

async function makeRunDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'atd-flake-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const artifacts = join(dir, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(FIXTURES, 'test-case-ir.json'),
    join(artifacts, 'test-case-ir.json'),
  );
  return dir;
}

function result(caseId: string, status: string, extra: AnyDict = {}): AnyDict {
  const failed = status === 'failed' || status === 'error';
  return {
    case_id: caseId,
    code_artifact: `tests/flake/${caseId.toLowerCase()}.py`,
    status,
    duration_ms: 1,
    failure_category: failed ? 'sut_bug' : null,
    skip_reason: status === 'skipped' ? 'not applicable' : null,
    message: null,
    evidence: [],
    retry_of: null,
    ...extra,
  };
}

function run(
  index: number,
  results: AnyDict[],
  options: { codeHash?: string | null; env?: string | null } = {},
): AnyDict {
  return {
    run_id: `RUN-flake-${index}`,
    adapter: 'pytest-local',
    adapter_version: '1.0.0',
    engine: 'pytest',
    engine_version: '8.0.0',
    env_fingerprint: options.env === undefined ? ENV_A : options.env,
    code_manifest_hash: options.codeHash === undefined ? CODE_A : options.codeHash,
    started_at: `2026-12-05T10:0${index}:00Z`,
    finished_at: `2026-12-05T10:0${index + 5}:00Z`,
    results,
    artifacts: [],
    metadata: {},
  };
}

async function writeExecutionReport(
  runDir: string,
  runs: AnyDict[],
): Promise<void> {
  await writeJson(join(runDir, 'artifacts', 'execution-report-ir.json'), {
    artifact_type: 'execution_report_ir',
    project_id: 'P-FLAKE',
    task_id: 'T-FLAKE',
    runs,
  });
}

function caseOf(report: Record<string, unknown>, caseId: string): AnyDict {
  const cases = report['cases'] as AnyDict[];
  const found = cases.find((item) => item['case_id'] === caseId);
  assert.ok(found !== undefined, `case ${caseId} missing from flake report`);
  return found as AnyDict;
}

test('passed then failed across runs is flaky', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'passed')]),
    run(1, [result('TC-FLAKE-001', 'failed')]),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  const item = caseOf(report, 'TC-FLAKE-001');
  assert.equal(item['flaky'], true);
  assert.equal(item['attempts'], 2);
  assert.equal(item['passed_count'], 1);
  assert.equal(item['failed_count'], 1);
  assert.deepEqual(item['statuses'], ['passed', 'failed']);
  assert.equal(item['pass_rate'], 0.5);
  assert.equal(item['last_status'], 'failed');
});

test('passed then passed is not flaky', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'passed')]),
    run(1, [result('TC-FLAKE-001', 'passed')]),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  const item = caseOf(report, 'TC-FLAKE-001');
  assert.equal(item['flaky'], false);
  assert.equal(item['passed_count'], 2);
  assert.equal(item['pass_rate'], 1);
});

test('consistently failed runs are not flaky', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'failed')]),
    run(1, [result('TC-FLAKE-001', 'failed')]),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  const item = caseOf(report, 'TC-FLAKE-001');
  assert.equal(item['flaky'], false);
  assert.equal(item['passed_count'], 0);
  assert.equal(item['failed_count'], 2);
});

test('different code_manifest_hash groups are never flaky together', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'passed')], { codeHash: CODE_A }),
    run(1, [result('TC-FLAKE-001', 'failed')], { codeHash: CODE_B }),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  const cases = report['cases'] as AnyDict[];
  assert.equal(cases.length, 2);
  for (const item of cases) {
    assert.equal(item['attempts'], 1);
    assert.equal(item['flaky'], false);
  }
  assert.deepEqual(
    cases.map((item) => item['code_manifest_hash']).sort(),
    [CODE_A, CODE_B],
  );
});

test('skipped and blocked do not form a flaky pair', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'skipped')]),
    run(1, [result('TC-FLAKE-001', 'blocked')]),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  const item = caseOf(report, 'TC-FLAKE-001');
  assert.equal(item['flaky'], false);
  assert.deepEqual(item['statuses'], ['skipped', 'blocked']);
  assert.equal(item['skipped_count'], 1);
  assert.equal(item['blocked_count'], 1);
});

test('statuses are ordered and unique across three runs', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'passed')]),
    run(1, [result('TC-FLAKE-001', 'failed')]),
    run(2, [result('TC-FLAKE-001', 'passed')]),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  const item = caseOf(report, 'TC-FLAKE-001');
  assert.deepEqual(item['statuses'], ['passed', 'failed']);
  assert.equal(item['attempts'], 3);
  assert.equal(item['pass_rate'], 0.6667);
  assert.equal(item['last_status'], 'passed');
});

test('high-risk flaky case is marked high and summary counts it', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [
      result('TC-FLAKE-001', 'passed'),
      result('TC-FLAKE-002', 'passed'),
    ]),
    run(1, [
      result('TC-FLAKE-001', 'failed'),
      result('TC-FLAKE-002', 'passed'),
    ]),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  assert.equal(caseOf(report, 'TC-FLAKE-001')['risk'], 'high');
  assert.equal(caseOf(report, 'TC-FLAKE-002')['risk'], 'low');
  assert.deepEqual(report['summary'], {
    total: 2,
    flaky: 1,
    high_risk_flaky: 1,
    quarantined: 1,
  });
});

test('missing code hash and env group under unknown and stay separate', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'passed')], { codeHash: null, env: null }),
    run(1, [result('TC-FLAKE-001', 'failed')], { codeHash: null, env: null }),
    run(2, [result('TC-FLAKE-001', 'passed')], { codeHash: null, env: ENV_A }),
  ]);

  const { report } = analyzeExecutionFlakes({ runDir });
  const cases = report['cases'] as AnyDict[];
  assert.equal(cases.length, 2);
  const unknownGroup = cases.find((item) => item['env_fingerprint'] === null);
  assert.ok(unknownGroup !== undefined);
  assert.equal(unknownGroup['code_manifest_hash'], 'unknown');
  assert.equal(unknownGroup['attempts'], 2);
  assert.equal(unknownGroup['flaky'], true);
  const envGroup = cases.find((item) => item['env_fingerprint'] === ENV_A);
  assert.ok(envGroup !== undefined);
  assert.equal(envGroup['flaky'], false);
});

test('flake report validates against the schema', async (t) => {
  const runDir = await makeRunDir(t);
  await writeExecutionReport(runDir, [
    run(0, [result('TC-FLAKE-001', 'passed')]),
    run(1, [result('TC-FLAKE-001', 'failed')]),
  ]);

  const { report, reportPath } = analyzeExecutionFlakes({ runDir });
  assert.deepEqual(validateArtifact(report, FLAKE_SCHEMA, SCHEMAS), []);
  assert.match(String(report['content_hash']), /^sha256:[a-f0-9]{64}$/);
  assert.equal(reportPath, join(runDir, 'artifacts', 'flake-report-ir.json'));
});
