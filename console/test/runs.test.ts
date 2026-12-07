import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixtureRun(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-04T10:00:00Z',
      phases: { A1: { status: 'running', started_at: '2026-12-04T10:00:01Z' } },
      gates: { G3: 'fail' },
    }),
  );
  await mkdir(join(runDir, 'final'), { recursive: true });
  await writeFile(
    join(runDir, 'final', 'test-design-report.md'),
    '# 测试设计报告\n',
  );
  const plainRunDir = join(root, 'projects', 'P1', 'runs', 'RUN-2');
  await mkdir(plainRunDir, { recursive: true });
  await writeFile(
    join(plainRunDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-2',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-04T09:00:00Z',
      phases: {},
      gates: {},
    }),
  );
  return root;
}

test('lists runs and returns status via the tool plane', async () => {
  const root = await fixtureRun();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const list = await app.inject({ url: '/api/runs', headers: auth });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items[0].runId, 'RUN-1');
  assert.equal(list.json().items[0].hasReport, true);
  const plain = list
    .json()
    .items.find((item: { runId: string }) => item.runId === 'RUN-2');
  assert.equal(plain.hasReport, false);
  assert.equal(list.json().items[0].signals.failedGates, 1);
  assert.equal(list.json().items[0].signals.todoCount, 1);
  assert.equal(
    list.json().items[0].lastEventAt,
    '2026-12-04T10:00:01Z',
  );
  const projects = await app.inject({ url: '/api/projects', headers: auth });
  assert.equal(projects.statusCode, 200);
  assert.deepEqual(projects.json().items, ['P1']);
  const detail = await app.inject({ url: '/api/runs/P1/RUN-1', headers: auth });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().current_phase, 'A1');
  await app.close();
});

test('missing run is 404 and traversal is 400', async () => {
  const root = await fixtureRun();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  assert.equal(
    (await app.inject({ url: '/api/runs/P1/NOPE', headers: auth })).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        url: '/api/runs/P1/..%2F..%2Fetc',
        headers: auth,
      })
    ).statusCode,
    400,
  );
  await app.close();
});
