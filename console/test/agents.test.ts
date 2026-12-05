import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-agents-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await mkdir(join(runDir, 'logs'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-04T10:00:00Z',
      phases: { A6: { status: 'running', started_at: '2026-12-04T10:00:01Z' } },
      gates: {},
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'module-plan.json'),
    JSON.stringify({ modules: { order: {}, payment: {} } }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'module-progress.json'),
    JSON.stringify({ modules: { order: { status: 'passed' } } }),
  );
  await writeFile(
    join(runDir, 'logs', 'audit.jsonl'),
    JSON.stringify({
      timestamp: '2026-12-04T10:00:02Z',
      event: 'module_started',
      phase: 'A6',
      module: 'payment',
      agent: 'module-case-designer',
    }) + '\n',
  );
  return root;
}

test('agents view joins DAG, profiles, phases, and module progress', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/agents',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const items = response.json().items as Array<Record<string, unknown>>;
  assert.equal(items.length, 12);

  const a1 = items.find((item) => item.phase === 'A1') as Record<string, unknown>;
  assert.equal(a1.agentId, 'requirement-analyzer');
  assert.ok((a1.skills as string[]).includes('requirement-analysis'));

  const a6 = items.find((item) => item.phase === 'A6') as Record<string, unknown>;
  assert.equal(a6.agentId, 'module-case-designer');
  assert.equal(a6.status, 'running');
  assert.equal(a6.modulesTotal, 2);
  assert.equal(a6.modulesFinished, 1);
  assert.equal(a6.module, 'payment');
  await app.close();
});
