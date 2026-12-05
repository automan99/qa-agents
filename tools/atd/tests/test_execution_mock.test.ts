import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MockExecutionAdapter } from '../execution_mock.js';
import type { ExecutionPlanItem } from '../execution_types.js';

function planItem(caseId: string): ExecutionPlanItem {
  return {
    case_id: caseId,
    code_artifact: `tests/${caseId.toLowerCase()}.py`,
    env_type: 'default',
    testbed: null,
    scenes: ['common'],
    shard_id: 'shard-001',
  };
}

const PATHS = {
  runDir: '/non-existent/run',
  codeRoot: '/non-existent/code',
};

test('mock defaults every plan item to passed without touching the filesystem', () => {
  const adapter = new MockExecutionAdapter();
  const raw = adapter.execute({
    ...PATHS,
    plan: { items: [planItem('TC-A'), planItem('TC-B')] },
  });

  assert.equal(raw.provider, 'mock-pytest');
  assert.equal(raw.provider_version, '1.0.0');
  assert.equal(raw.engine, 'pytest');
  assert.equal(raw.engine_version, null);
  assert.equal(raw.started_at, raw.finished_at);
  assert.deepEqual(raw.artifacts, []);
  assert.deepEqual(raw.metadata, { mock: true });
  assert.deepEqual(raw.results, [
    {
      case_id: 'TC-A',
      code_artifact: 'tests/tc-a.py',
      status: 'passed',
      duration_ms: 1,
      failure_category: null,
      skip_reason: null,
      message: null,
      evidence: [],
      retry_of: null,
    },
    {
      case_id: 'TC-B',
      code_artifact: 'tests/tc-b.py',
      status: 'passed',
      duration_ms: 1,
      failure_category: null,
      skip_reason: null,
      message: null,
      evidence: [],
      retry_of: null,
    },
  ]);
});

test('mockResults override status, category, skip reason, message, and duration', () => {
  const adapter = new MockExecutionAdapter();
  const raw = adapter.execute({
    ...PATHS,
    plan: {
      items: [planItem('TC-A'), planItem('TC-B'), planItem('TC-C')],
    },
    mockResults: [
      {
        case_id: 'TC-A',
        status: 'failed',
        failure_category: 'sut_bug',
        message: 'assertion mismatch',
        duration_ms: 42,
      },
      { case_id: 'TC-B', status: 'skipped' },
      { case_id: 'TC-C', status: 'passed', duration_ms: 7 },
    ],
  });

  const byId = new Map(raw.results.map((result) => [result.case_id, result]));
  assert.deepEqual(byId.get('TC-A'), {
    case_id: 'TC-A',
    code_artifact: 'tests/tc-a.py',
    status: 'failed',
    duration_ms: 42,
    failure_category: 'sut_bug',
    skip_reason: null,
    message: 'assertion mismatch',
    evidence: [],
    retry_of: null,
  });
  // 无理由的 skip 原样保留 null，由 E-G3 阻断。
  assert.equal(byId.get('TC-B')?.status, 'skipped');
  assert.equal(byId.get('TC-B')?.skip_reason, null);
  assert.equal(byId.get('TC-B')?.duration_ms, 1);
  assert.equal(byId.get('TC-C')?.status, 'passed');
  assert.equal(byId.get('TC-C')?.duration_ms, 7);
});

test('mock capabilities and preflight are deterministic', () => {
  const adapter = new MockExecutionAdapter();
  const firstCapabilities = adapter.capabilities();
  const secondCapabilities = adapter.capabilities();

  assert.deepEqual(firstCapabilities, secondCapabilities);
  assert.equal(firstCapabilities.provider, 'mock-pytest');
  assert.deepEqual(firstCapabilities.scenes, []);
  assert.equal(firstCapabilities.requires_python, false);
  assert.match(firstCapabilities.description, /must not be used for real assurance/i);

  const firstPreflight = adapter.preflight(PATHS);
  const secondPreflight = adapter.preflight(PATHS);
  assert.deepEqual(firstPreflight, secondPreflight);
  assert.equal(firstPreflight.provider, 'mock-pytest');
  assert.equal(firstPreflight.provider_version, '1.0.0');
  assert.equal(firstPreflight.status, 'pass');
  assert.deepEqual(firstPreflight.checks, [
    {
      check: 'mock_provider',
      status: 'pass',
      detail: 'deterministic mock; not a real execution',
    },
  ]);
  assert.deepEqual(firstPreflight.blocking, []);
  assert.equal(firstPreflight.env_fingerprint, null);
});
