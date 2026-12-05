import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { deriveAutomationDesign } from '../automation_design.js';
import { planAutomation } from '../automation_plan.js';
import { scaffoldAutomation } from '../automation_scaffold.js';
import { MockExecutionAdapter } from '../execution_mock.js';
import { checkExecutionGate, recordExecution } from '../execution_record.js';
import type {
  ExecutionPlanItem,
  RawExecutionResult,
} from '../execution_types.js';
import { repoPath, tempDir } from './helpers.js';

const DESIGN_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'design',
);

type Dict = Record<string, unknown>;

interface BuiltRun {
  runDir: string;
  codeRoot: string;
  items: Dict[];
}

/** P2 静态链：derive → plan → scaffold，得到可执行计划。 */
async function buildAutomationRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<BuiltRun> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifacts = join(runDir, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(DESIGN_FIXTURES, 'case-ir-basic.json'),
    join(artifacts, 'test-case-ir.json'),
  );
  await copyFile(
    join(DESIGN_FIXTURES, 'interface-ir-orders.json'),
    join(artifacts, 'interface-ir-orders.json'),
  );

  deriveAutomationDesign({ runDir, projectId: 'PROJ-1' });
  const planned = planAutomation({
    runDir,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });
  scaffoldAutomation({ runDir, projectId: 'PROJ-1', taskId: 'TASK-1' });

  const plan = planned.plan as Dict;
  const items = (plan['items'] as Dict[]) ?? [];
  return {
    runDir,
    codeRoot: join(runDir, 'workspace', 'code'),
    items,
  };
}

function executeMock(
  run: BuiltRun,
  mockResults?: Parameters<MockExecutionAdapter['execute']>[0]['mockResults'],
): RawExecutionResult {
  return new MockExecutionAdapter().execute({
    runDir: run.runDir,
    codeRoot: run.codeRoot,
    plan: { items: run.items as unknown as ExecutionPlanItem[] },
    mockResults,
  });
}

function resultsOf(report: Record<string, unknown>): Dict[] {
  const run = (report['runs'] as Dict[])[0];
  return (run['results'] as Dict[]) ?? [];
}

test('full chain: every plan item has a result and all-pass mock passes E-G3', async (t) => {
  const run = await buildAutomationRun(t);
  assert.ok(run.items.length > 0);

  const raw = executeMock(run);
  // mock 适配器不启动任何 Python 进程：metadata 标记为 mock，且不写日志/产物。
  assert.equal(raw.provider, 'mock-pytest');
  assert.equal(raw.metadata['mock'], true);
  assert.deepEqual(raw.artifacts, []);
  assert.ok(!existsSync(join(run.runDir, 'logs')));

  const { report } = recordExecution({ runDir: run.runDir, raw });
  const results = resultsOf(report);
  assert.equal(results.length, run.items.length);
  assert.deepEqual(
    results.map((result) => result['case_id']),
    run.items.map((item) => item['case_id']),
  );
  for (const result of results) {
    assert.equal(result['status'], 'passed');
  }

  const gate = checkExecutionGate(run.runDir, { allowMock: true });
  assert.equal(gate.gate, 'E-G3');
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
});

test('Connection refused failure is classified environment and only warns', async (t) => {
  const run = await buildAutomationRun(t);
  const caseId = String(run.items[0]['case_id']);

  const raw = executeMock(run, [
    {
      case_id: caseId,
      status: 'failed',
      message: 'Connection refused by the target host',
    },
  ]);
  const { report } = recordExecution({ runDir: run.runDir, raw });
  const failed = resultsOf(report).find(
    (result) => result['case_id'] === caseId,
  );
  assert.equal(failed?.['status'], 'failed');
  assert.equal(failed?.['failure_category'], 'environment');

  const gate = checkExecutionGate(run.runDir, { allowMock: true });
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
  assert.deepEqual(gate.warnings, [`environment_failure: ${caseId}`]);
});

test('failure with no environment marker is classified other and blocks', async (t) => {
  const run = await buildAutomationRun(t);
  const caseId = String(run.items[0]['case_id']);

  const raw = executeMock(run, [
    {
      case_id: caseId,
      status: 'failed',
      message: 'expected 201, got 500',
    },
  ]);
  const { report } = recordExecution({ runDir: run.runDir, raw });
  const failed = resultsOf(report).find(
    (result) => result['case_id'] === caseId,
  );
  assert.equal(failed?.['failure_category'], 'other');

  const gate = checkExecutionGate(run.runDir, { allowMock: true });
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes(`unclassified_failure: ${caseId}`));
});

test('skipped without a reason blocks E-G3', async (t) => {
  const run = await buildAutomationRun(t);
  const caseId = String(run.items[0]['case_id']);

  const raw = executeMock(run, [{ case_id: caseId, status: 'skipped' }]);
  const { report } = recordExecution({ runDir: run.runDir, raw });
  const skipped = resultsOf(report).find(
    (result) => result['case_id'] === caseId,
  );
  assert.equal(skipped?.['status'], 'skipped');
  assert.equal(skipped?.['skip_reason'], null);

  const gate = checkExecutionGate(run.runDir, { allowMock: true });
  assert.equal(gate.status, 'fail');
  assert.deepEqual(gate.blockers, [`missing_skip_reason: ${caseId}`]);
});
