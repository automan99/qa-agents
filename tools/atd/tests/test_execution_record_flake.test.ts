import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { analyzeExecutionFlakes } from '../flake.js';
import { checkExecutionGate, recordExecution } from '../execution_record.js';
import type {
  ExecutionCaseResult,
  FailureCategory,
  RawExecutionResult,
} from '../execution_types.js';
import { repoPath } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'flake',
);

type AnyDict = Record<string, any>;

const ENV_A = 'sha256:' + 'e'.repeat(64);

interface CaseSpec {
  caseId: string;
  status: ExecutionCaseResult['status'];
  category?: FailureCategory;
}

async function makeRunDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'atd-flake-record-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const artifacts = join(dir, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(FIXTURES, 'automation-plan-ir.json'),
    join(artifacts, 'automation-plan-ir.json'),
  );
  await copyFile(
    join(FIXTURES, 'code-manifest.json'),
    join(artifacts, 'code-manifest.json'),
  );
  await copyFile(
    join(FIXTURES, 'test-case-ir.json'),
    join(artifacts, 'test-case-ir.json'),
  );
  return dir;
}

function rawRun(
  specs: CaseSpec[],
  options: { finishedAt?: string; envFingerprint?: string } = {},
): RawExecutionResult {
  const results: ExecutionCaseResult[] = specs.map((spec) => ({
    case_id: spec.caseId,
    code_artifact: `tests/flake/${spec.caseId.toLowerCase()}.py`,
    status: spec.status,
    duration_ms: 1,
    failure_category:
      spec.category !== undefined
        ? spec.category
        : spec.status === 'failed'
          ? 'sut_bug'
          : null,
    skip_reason: null,
    message: null,
    evidence: [],
    retry_of: null,
  }));
  return {
    provider: 'pytest-local',
    provider_version: '1.0.0',
    engine: 'pytest',
    engine_version: '8.0.0',
    started_at: '2026-12-05T10:00:00Z',
    finished_at: options.finishedAt ?? '2026-12-05T10:05:00Z',
    results,
    artifacts: [],
    metadata: { env_fingerprint: options.envFingerprint ?? ENV_A },
  };
}

function runsOf(report: Record<string, unknown>): AnyDict[] {
  return report['runs'] as AnyDict[];
}

test('append preserves earlier runs and replaces the same semantic run', async (t) => {
  const runDir = await makeRunDir(t);
  const first = rawRun(
    [
      { caseId: 'TC-FLAKE-001', status: 'passed' },
      { caseId: 'TC-FLAKE-002', status: 'passed' },
    ],
    { finishedAt: '2026-12-05T10:01:00Z' },
  );
  const second = rawRun(
    [
      { caseId: 'TC-FLAKE-001', status: 'failed' },
      { caseId: 'TC-FLAKE-002', status: 'passed' },
    ],
    { finishedAt: '2026-12-05T10:02:00Z' },
  );

  const firstReport = recordExecution({
    runDir,
    raw: first,
    append: true,
  }).report;
  assert.equal(runsOf(firstReport).length, 1);

  const secondReport = recordExecution({
    runDir,
    raw: second,
    append: true,
  }).report;
  const afterSecond = runsOf(secondReport);
  assert.equal(afterSecond.length, 2);
  const runIds = afterSecond.map((run) => run['run_id']);
  assert.equal(new Set(runIds).size, 2);

  // 同一语义 run（run_id 相同、仅时间戳变化）原位替换而非重复追加。
  const secondAgain = rawRun(
    [
      { caseId: 'TC-FLAKE-001', status: 'failed' },
      { caseId: 'TC-FLAKE-002', status: 'passed' },
    ],
    { finishedAt: '2026-12-05T10:03:00Z' },
  );
  const thirdReport = recordExecution({
    runDir,
    raw: secondAgain,
    append: true,
  }).report;
  const afterThird = runsOf(thirdReport);
  assert.equal(afterThird.length, 2);
  assert.deepEqual(
    afterThird.map((run) => run['run_id']),
    runIds,
  );
  assert.equal(afterThird[1]['finished_at'], '2026-12-05T10:03:00Z');

  // 非追加模式仍覆盖整个报告。
  const replaced = recordExecution({
    runDir,
    raw: second,
    append: false,
  }).report;
  assert.equal(runsOf(replaced).length, 1);
});

async function makeFlakyRunDir(t: TestContext): Promise<string> {
  const runDir = await makeRunDir(t);
  recordExecution({
    runDir,
    append: true,
    raw: rawRun(
      [
        { caseId: 'TC-FLAKE-001', status: 'passed' },
        { caseId: 'TC-FLAKE-002', status: 'passed' },
      ],
      { finishedAt: '2026-12-05T10:01:00Z' },
    ),
  });
  recordExecution({
    runDir,
    append: true,
    raw: rawRun(
      [
        { caseId: 'TC-FLAKE-001', status: 'failed' },
        { caseId: 'TC-FLAKE-002', status: 'failed' },
      ],
      { finishedAt: '2026-12-05T10:02:00Z' },
    ),
  });
  analyzeExecutionFlakes({ runDir });
  return runDir;
}

test('E-G3 blocks a high-risk flaky case and warns on a low-risk one', async (t) => {
  const runDir = await makeFlakyRunDir(t);

  const gate = checkExecutionGate(runDir);
  assert.equal(gate.gate, 'E-G3');
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('flaky_case: TC-FLAKE-001'));
  assert.ok(!gate.blockers.includes('flaky_case: TC-FLAKE-002'));
  assert.ok(gate.warnings.includes('flaky_case: TC-FLAKE-002'));
});

test('allowFlaky downgrades the flaky blocker to a warning', async (t) => {
  const runDir = await makeFlakyRunDir(t);

  const gate = checkExecutionGate(runDir, { allowFlaky: true });
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
  assert.ok(gate.warnings.includes('flaky_case: TC-FLAKE-001'));
  assert.ok(gate.warnings.includes('flaky_case: TC-FLAKE-002'));
});

test('existing all-pass behavior is unchanged', async (t) => {
  const runDir = await makeRunDir(t);
  recordExecution({
    runDir,
    raw: rawRun([
      { caseId: 'TC-FLAKE-001', status: 'passed' },
      { caseId: 'TC-FLAKE-002', status: 'passed' },
    ]),
  });

  const gate = checkExecutionGate(runDir);
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
  assert.deepEqual(gate.warnings, []);
});

test('existing missing-result behavior is unchanged', async (t) => {
  const runDir = await makeRunDir(t);
  recordExecution({
    runDir,
    raw: rawRun([{ caseId: 'TC-FLAKE-001', status: 'passed' }]),
  });

  const gate = checkExecutionGate(runDir);
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('blocked: TC-FLAKE-002'));
});

test('existing failure classification behavior is unchanged', async (t) => {
  const environmentDir = await makeRunDir(t);
  recordExecution({
    runDir: environmentDir,
    raw: rawRun([
      { caseId: 'TC-FLAKE-001', status: 'failed', category: 'environment' },
      { caseId: 'TC-FLAKE-002', status: 'passed' },
    ]),
  });
  const environmentGate = checkExecutionGate(environmentDir);
  assert.equal(environmentGate.status, 'pass');
  assert.deepEqual(environmentGate.warnings, [
    'environment_failure: TC-FLAKE-001',
  ]);

  const otherDir = await makeRunDir(t);
  recordExecution({
    runDir: otherDir,
    raw: rawRun([
      { caseId: 'TC-FLAKE-001', status: 'failed', category: null },
      { caseId: 'TC-FLAKE-002', status: 'passed' },
    ]),
  });
  // 无环境标记的失败归为 other，并阻断。
  const otherGate = checkExecutionGate(otherDir);
  assert.equal(otherGate.status, 'fail');
  assert.ok(otherGate.blockers.includes('unclassified_failure: TC-FLAKE-001'));
});
