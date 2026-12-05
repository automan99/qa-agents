import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { initRun } from '../init_run.js';
import { updatePhase } from '../run_state.js';
import { runCli, tempDir } from './helpers.js';

test('update phase persists', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  updatePhase(runDir, 'A1', 'passed');
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    Record<string, Record<string, unknown>>
  >;
  assert.equal(run['phases']['A1']['status'], 'passed');
});

test('plan advances after phase update', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  updatePhase(runDir, 'A1', 'passed');
  const result = await runCli(['plan', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(readFileSync(join(runDir, 'plan.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(plan['ready'], ['A2']);
});

test('running sets started at once', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  updatePhase(runDir, 'A1', 'running');
  const first = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    Record<string, Record<string, unknown>>
  >;
  const started = first['phases']['A1']['started_at'];
  updatePhase(runDir, 'A1', 'running');
  const again = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    Record<string, Record<string, unknown>>
  >;
  assert.equal(again['phases']['A1']['started_at'], started);
  assert.ok(!('finished_at' in again['phases']['A1']));
});

test('terminal sets finished at and keeps started', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  updatePhase(runDir, 'A1', 'running');
  updatePhase(runDir, 'A1', 'passed');
  const phase = (
    JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
      string,
      Record<string, Record<string, unknown>>
    >
  )['phases']['A1'];
  assert.equal(phase['status'], 'passed');
  assert.ok('started_at' in phase);
  assert.ok('finished_at' in phase);
});
