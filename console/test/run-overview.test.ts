import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-overview-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-06T00:00:00Z',
      phases: { A6: { status: 'running' } },
      gates: { G3: 'pass' },
      inputs: [
        {
          path: join(root, 'specs', '别的需求', 'doc.md'),
          name: 'doc.md',
          size: 1,
          sha256: 'sha256:' + 'a'.repeat(64),
        },
      ],
      requirement: '交易/订单退款',
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'execution-report-ir.json'),
    JSON.stringify({
      artifact_type: 'execution_report_ir',
      runs: [
        {
          run_id: 'RUN-A',
          started_at: '2026-12-06T01:00:00Z',
          finished_at: '2026-12-06T01:02:00Z',
          results: [
            {
              case_id: 'TC-1',
              code_artifact: 'a.py',
              status: 'passed',
              duration_ms: 100,
              message: null,
            },
            {
              case_id: 'TC-2',
              code_artifact: 'b.py',
              status: 'failed',
              duration_ms: 200,
              message: 'assert failed',
            },
            {
              case_id: 'TC-3',
              code_artifact: 'c.py',
              status: 'skipped',
              duration_ms: 0,
              message: null,
            },
          ],
          artifacts: [
            {
              kind: 'junit',
              path: 'artifacts/execution/junit.xml',
              hash: null,
            },
          ],
        },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      test_cases: [
        { case_id: 'TC-1', module: '退款流程' },
        { case_id: 'TC-2', module: '退款金额' },
        { case_id: 'TC-3', module: '退款金额' },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'test-point-ir.json'),
    JSON.stringify({
      test_points: [
        { id: 'TP-1', status: 'covered' },
        { id: 'TP-2', status: 'not_applicable' },
        { id: 'TP-3', status: 'uncovered' },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'automation-coverage-ir.json'),
    JSON.stringify({
      artifact_type: 'automation_coverage_ir',
      summary: { total: 4, verified: 2 },
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'code-manifest.json'),
    JSON.stringify({
      artifact_type: 'code_manifest',
      files: [{ path: 'a.py' }, { path: 'b.py' }],
    }),
  );
  return root;
}

test('overview summarizes execution, artifacts, and explicit requirement', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN, productRoot: root }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/overview',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.execution.total, 3);
  assert.equal(body.execution.passed, 1);
  assert.equal(body.execution.failed, 1);
  assert.equal(body.execution.skipped, 1);
  assert.equal(body.execution.passRate, 33);
  assert.equal(body.execution.coverageRate, 50);
  const flow = body.execution.modules.find(
    (item: { name: string }) => item.name === '退款流程',
  );
  const amount = body.execution.modules.find(
    (item: { name: string }) => item.name === '退款金额',
  );
  assert.deepEqual(flow, { name: '退款流程', total: 1, passed: 1, failed: 0 });
  assert.deepEqual(amount, { name: '退款金额', total: 2, passed: 0, failed: 1 });
  assert.deepEqual(body.execution.failures, [
    { caseId: 'TC-2', message: 'assert failed' },
  ]);
  assert.ok(
    body.execution.reportPaths.includes('artifacts/execution/junit.xml'),
  );
  assert.deepEqual(body.testPoints, {
    total: 3,
    covered: 1,
    notApplicable: 1,
    uncovered: 1,
  });
  assert.equal(body.testCaseCount, 3);
  assert.equal(body.automationFileCount, 2);
  assert.deepEqual(body.requirement, {
    path: '交易/订单退款',
    name: '订单退款',
  });
  await app.close();
});

test('overview does not infer a requirement from run input paths', async () => {
  const root = await fixture();
  const runPath = join(root, 'projects', 'P1', 'runs', 'RUN-1', 'run.json');
  const run = JSON.parse(await readFile(runPath, 'utf8'));
  delete run.requirement;
  await writeFile(runPath, JSON.stringify(run));
  const app = buildServer(loadConfig({ root, token: TOKEN, productRoot: root }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/overview',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.json().requirement, null);
  await app.close();
});

test('missing optional artifacts produce nulls, not fake data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-overview-empty-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '',
      phases: {},
      gates: {},
    }),
  );
  const app = buildServer(loadConfig({ root, token: TOKEN, productRoot: root }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/overview',
    headers: { 'x-atd-token': TOKEN },
  });
  const body = response.json();
  assert.equal(body.execution, null);
  assert.equal(body.testPoints, null);
  assert.equal(body.testCaseCount, null);
  assert.equal(body.requirement, null);
  await app.close();
});
