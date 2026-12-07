import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { DEFAULT_PHASES, initRun } from '../init_run.js';
import { completeRun, recordGate, updatePhase } from '../run_state.js';
import { runCli, tempDir } from './helpers.js';

type Dict = Record<string, any>;

function readRun(runDir: string): Dict {
  return JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Dict;
}

async function designRun(
  t: Parameters<typeof tempDir>[0],
  options: Parameters<typeof initRun>[5] = {},
): Promise<string> {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc], 'first-design', options);
}

function markAllPhasesPassed(runDir: string, skip: string[] = []): void {
  for (const phase of DEFAULT_PHASES) {
    if (!skip.includes(phase)) updatePhase(runDir, phase, 'passed');
  }
}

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

test('run auto-completes when every phase is terminal and all gates pass', async (t) => {
  const runDir = await designRun(t);
  markAllPhasesPassed(runDir);
  for (const gate of ['G1', 'G2', 'G3', 'G4']) recordGate(runDir, gate, 'pass');
  assert.equal(readRun(runDir)['state'], 'running');
  recordGate(runDir, 'G5', 'pass');
  assert.equal(readRun(runDir)['state'], 'completed');
});

test('run stays running while a phase is not terminal', async (t) => {
  const runDir = await designRun(t);
  markAllPhasesPassed(runDir, ['A9']);
  for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5']) {
    recordGate(runDir, gate, 'pass');
  }
  assert.equal(readRun(runDir)['state'], 'running');
  updatePhase(runDir, 'A9', 'running');
  assert.equal(readRun(runDir)['state'], 'running');
  updatePhase(runDir, 'A9', 'passed');
  assert.equal(readRun(runDir)['state'], 'completed');
});

test('failed gate prevents completion', async (t) => {
  const runDir = await designRun(t);
  markAllPhasesPassed(runDir);
  for (const gate of ['G1', 'G2', 'G3', 'G4']) recordGate(runDir, gate, 'pass');
  recordGate(runDir, 'G5', 'fail');
  assert.equal(readRun(runDir)['state'], 'running');
});

test('automation profile requires E gates before completion', async (t) => {
  const runDir = await designRun(t, {
    automation: { enabled: true, scope: 'full' },
  });
  markAllPhasesPassed(runDir);
  for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5']) {
    recordGate(runDir, gate, 'pass');
  }
  assert.equal(readRun(runDir)['state'], 'running');
  for (const gate of ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5']) {
    recordGate(runDir, gate, 'pass');
  }
  assert.equal(readRun(runDir)['state'], 'completed');
});

test('complete-run backfills an already-finished run', async (t) => {
  const runDir = await designRun(t);
  const run = readRun(runDir);
  for (const phase of DEFAULT_PHASES) {
    run['phases'][phase] = { status: 'passed' };
  }
  run['gates'] = { G1: 'pass', G2: 'pass', G3: 'pass', G4: 'pass', G5: 'pass' };
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(run), 'utf8');

  const result = await runCli(['complete-run', '--run-dir', runDir, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout) as Dict;
  assert.equal(body['state'], 'completed');
  assert.equal(body['changed'], true);
  assert.equal(readRun(runDir)['state'], 'completed');

  const again = await runCli(['complete-run', '--run-dir', runDir, '--json']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal((JSON.parse(again.stdout) as Dict)['changed'], false);
});

test('complete-run refuses an unfinished run', async (t) => {
  const runDir = await designRun(t);
  markAllPhasesPassed(runDir, ['A9']);
  for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5']) {
    recordGate(runDir, gate, 'pass');
  }
  const result = await runCli(['complete-run', '--run-dir', runDir, '--json']);
  assert.equal(result.status, 1);
  const body = JSON.parse(result.stdout) as Dict;
  assert.equal(body['state'], 'running');
  assert.equal(body['changed'], false);
  assert.ok(
    (body['blockers'] as string[]).some((item) => item.includes('A9')),
    JSON.stringify(body['blockers']),
  );
});
