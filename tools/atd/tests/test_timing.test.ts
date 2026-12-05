import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { buildTimingReport } from '../timing.js';
import { runCli, tempDir } from './helpers.js';

test('summarizes phase and module wall clock', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      dag: 'first-design',
      phases: {
        A1: {
          status: 'passed',
          started_at: '2026-12-05T10:00:00Z',
          finished_at: '2026-12-05T10:05:00Z',
        },
        A2: {
          status: 'passed',
          started_at: '2026-12-05T10:05:00Z',
          finished_at: '2026-12-05T10:06:00Z',
        },
      },
    }),
  );
  writeFileSync(
    join(run, 'artifacts', 'module-progress.json'),
    JSON.stringify({
      modules: {
        auth: {
          phase: 'A6',
          status: 'passed',
          started_at: '2026-12-05T10:06:00Z',
          finished_at: '2026-12-05T10:09:00Z',
        },
      },
    }),
  );

  const report = buildTimingReport(run);
  assert.equal(report.run_id, 'RUN-1');
  assert.equal(report.sum_phase_ms, 360_000);
  assert.equal(report.phases[0]?.duration_ms, 300_000);
  assert.equal(report.modules[0]?.module, 'auth');
  assert.equal(report.modules[0]?.duration_ms, 180_000);
});

test('run-timing CLI emits JSON', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(run, { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-2',
      dag: 'first-design',
      phases: {
        A1: {
          status: 'passed',
          started_at: '2026-12-05T10:00:00Z',
          finished_at: '2026-12-05T10:01:00Z',
        },
      },
    }),
  );

  const result = await runCli(['run-timing', '--run-dir', run, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as Record<string, any>;
  assert.equal(report['run_id'], 'RUN-2');
  assert.equal(report['sum_phase_ms'], 60_000);
});
