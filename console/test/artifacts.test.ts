import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixtureRun(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-artifacts-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts', 'cases'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-04T10:00:00Z',
      phases: {},
      gates: {},
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({ artifact_id: 'REQ-IR-1', artifact_type: 'requirement_ir', requirements: [] }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'cases', 'order.json'),
    JSON.stringify({ artifact_type: 'test_case_ir', test_cases: [] }),
  );
  await writeFile(join(runDir, 'artifacts', 'notes.txt'), 'ignored');
  return root;
}

test('lists JSON artifacts and reads one', async () => {
  const root = await fixtureRun();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  const list = await app.inject({
    url: '/api/runs/P1/RUN-1/artifacts',
    headers: auth,
  });
  assert.equal(list.statusCode, 200);
  const items = list.json().items as Array<Record<string, unknown>>;
  assert.deepEqual(
    items.map((item) => item.key),
    ['cases/order.json', 'requirement-ir.json'],
  );
  assert.deepEqual(
    items.map((item) => item.artifactType),
    ['test_case_ir', 'requirement_ir'],
  );
  assert.equal(items[1].artifactId, 'REQ-IR-1');

  const raw = await app.inject({
    url: '/api/runs/P1/RUN-1/artifacts/requirement-ir.json',
    headers: auth,
  });
  assert.equal(raw.statusCode, 200);
  assert.equal(raw.json().artifactType, 'requirement_ir');
  assert.equal(raw.json().data.artifact_id, 'REQ-IR-1');

  await app.close();
});

test('rejects traversal keys and missing artifacts', async () => {
  const root = await fixtureRun();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  assert.equal(
    (
      await app.inject({
        url: '/api/runs/P1/RUN-1/artifacts/..%2Frun.json',
        headers: auth,
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await app.inject({
        url: '/api/runs/P1/RUN-1/artifacts/nope.json',
        headers: auth,
      })
    ).statusCode,
    404,
  );
  await app.close();
});
