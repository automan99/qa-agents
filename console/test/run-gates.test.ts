import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-gates-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'gates'), { recursive: true });
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-06T00:00:00Z',
      phases: { A1: { status: 'passed' } },
      gates: { G1: 'pass', G3: 'fail' },
    }),
  );
  await writeFile(
    join(runDir, 'gates', 'G3.json'),
    JSON.stringify({
      gate: 'G3',
      status: 'fail',
      blockers: ['missing obligation OBL-1'],
      warnings: ['review later'],
      checked_at: '2026-12-06T01:00:00Z',
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      obligations: [
        {
          obligation_id: 'OBL-1',
          coverage_item: '退款金额边界',
          risk_level: 'HIGH',
          status: 'uncovered',
          covered_by: { test_point_ids: ['TP-1'], test_case_ids: [] },
        },
        {
          obligation_id: 'OBL-2',
          coverage_item: '重复退款',
          risk_level: 'LOW',
          status: 'covered',
          covered_by: { test_point_ids: ['TP-2'], test_case_ids: ['TC-1'] },
        },
      ],
      summary: {},
    }),
  );
  return root;
}

test('gate view reads gate files and coverage obligations', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/gates',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(
    body.items.map((item: { id: string }) => item.id),
    ['G1', 'G3'],
  );
  const g3 = body.items.find((item: { id: string }) => item.id === 'G3');
  assert.equal(g3.status, 'fail');
  assert.deepEqual(g3.blockers, ['missing obligation OBL-1']);
  assert.equal(g3.checked_at, '2026-12-06T01:00:00Z');
  const g1 = body.items.find((item: { id: string }) => item.id === 'G1');
  assert.equal(g1.status, 'pass');
  assert.equal(g1.checked_at, null);
  assert.deepEqual(g1.blockers, []);
  assert.equal(body.coverage.counts.uncovered, 1);
  assert.equal(body.coverage.counts.covered, 1);
  assert.equal(body.coverage.items[0].testPointIds[0], 'TP-1');
  await app.close();
});

test('invalid gate file falls back to run status and reports a warning', async () => {
  const root = await fixture();
  await writeFile(join(root, 'projects', 'P1', 'runs', 'RUN-1', 'gates', 'G3.json'), '{');
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/gates',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.items.find((item: { id: string }) => item.id === 'G3').status, 'fail');
  assert.ok(body.warnings.some((warning: string) => warning.includes('G3.json')));
  await app.close();
});
