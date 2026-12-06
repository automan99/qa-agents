import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import {
  clearRunSignalCache,
  loadRunSignals,
  signalsFor,
} from '../src/runSignals.js';
import { listRuns } from '../src/runStore.js';
import { runSignals } from '../src/toolPlane.js';
import { TOKEN } from './helpers.js';

async function run(
  root: string,
  project: string,
  runId: string,
  state = 'running',
): Promise<void> {
  const dir = join(root, 'projects', project, 'runs', runId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'run.json'),
    JSON.stringify({
      run_id: runId,
      project_id: project,
      dag: 'first-design',
      state,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-02T00:00:00Z',
      phases: { A5: { status: 'running' } },
      gates: { G3: 'fail' },
    }),
  );
  await mkdir(join(dir, 'decisions'), { recursive: true });
  await writeFile(
    join(dir, 'decisions', 'DEC-D1.json'),
    JSON.stringify({
      schema_version: '1.0',
      decision_id: 'DEC-D1',
      run_id: runId,
      project_id: project,
      phase: 'A5',
      agent: null,
      kind: 'clarify',
      question: '退款时限？',
      context: null,
      options: [],
      allow_custom: false,
      blocking: true,
      dedupe_key: null,
      source_refs: [],
      status: 'open',
      answer: null,
      answered_via: null,
      answered_by: null,
      created_at: '2026-12-02T00:00:00Z',
      answered_at: null,
      expires_at: null,
      consumed_at: null,
    }),
  );
}

test('signals merge decisions and gates, and listRuns exposes them', async () => {
  clearRunSignalCache();
  const root = await mkdtemp(join(tmpdir(), 'atd-console-signals-'));
  await run(root, 'P1', 'RUN-1');
  await run(root, 'P1', 'RUN-2', 'passed');
  const config = loadConfig({ root, token: TOKEN });
  const loaded = await loadRunSignals(config);
  const one = loaded.map.get('P1/RUN-1');
  assert.equal(one?.open_decisions.length, 1);
  assert.equal(one?.failed_gates[0].gate, 'G3');
  assert.equal(one?.failed_gates[0].status, 'fail');
  assert.deepEqual(loaded.warnings, []);

  const items = await listRuns(config);
  const listOne = items.find((item) => item.runId === 'RUN-1');
  assert.equal(listOne?.signals?.openDecisions, 1);
  assert.equal(listOne?.signals?.failedGates, 1);
  assert.equal(listOne?.signals?.todoCount, 2);
  assert.equal(listOne?.signals?.tone, 'danger');
  assert.equal(listOne?.lastEventAt, '2026-12-02T00:00:00Z');
});

test('signalsFor keeps zero-todo runs normal', () => {
  const signals = signalsFor({
    run_dir: '/tmp/run',
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    state: 'running',
    current_phase: 'A5',
    active_phases: ['A5'],
    phases: {},
    gates: {},
    progress: { total_modules: 0, finished_modules: 0, running_modules: [] },
    last_event_at: null,
    pending_reviews: [],
    open_decisions: [],
    failed_gates: [],
  });
  assert.equal(signals.todoCount, 0);
  assert.equal(signals.tone, 'normal');
});

test('a missing tool-plane batch degrades to null signals', async () => {
  clearRunSignalCache();
  const root = await mkdtemp(join(tmpdir(), 'atd-console-signals-missing-'));
  await mkdir(join(root, 'projects'), { recursive: true });
  const config = loadConfig({ root, token: TOKEN, pluginRoot: '/nonexistent' });
  const loaded = await loadRunSignals(config);
  assert.deepEqual(loaded.map.size, 0);
  assert.ok(loaded.warnings.length > 0);
  const items = await listRuns(config);
  assert.deepEqual(items, []);
});

test('runSignals reads batches larger than the default 1MiB execFile buffer', async () => {
  clearRunSignalCache();
  const root = await mkdtemp(join(tmpdir(), 'atd-console-signals-large-'));
  const phases = Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => [
      `A${index + 1}`,
      {
        status: 'passed',
        started_at: '2026-12-01T00:00:00Z',
        finished_at: '2026-12-02T00:00:00Z',
      },
    ]),
  );
  await Promise.all(
    Array.from({ length: 900 }, async (_, index) => {
      const dir = join(root, 'projects', 'P1', 'runs', `RUN-${index}`);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'run.json'),
        JSON.stringify({
          run_id: `RUN-${index}`,
          project_id: 'P1',
          dag: 'first-design',
          state: 'passed',
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-02T00:00:00Z',
          phases,
          gates: { G1: 'pass', G2: 'pass', G3: 'fail' },
        }),
      );
    }),
  );
  const config = loadConfig({ root, token: TOKEN });
  const batch = await runSignals(config);
  assert.equal(batch.items.length, 900);
});
