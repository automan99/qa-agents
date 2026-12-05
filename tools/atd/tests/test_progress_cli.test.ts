import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { initRun } from '../init_run.js';
import { readJson, runCli, tempDir } from './helpers.js';

async function makeRun(t: TestContext): Promise<{ root: string; runDir: string }> {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  return { root: dir.path, runDir };
}

function readAudit(runDir: string): Array<Record<string, any>> {
  return readFileSync(join(runDir, 'logs', 'audit.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, any>);
}

test('update phase emits start and finish', async (t) => {
  const { runDir } = await makeRun(t);
  let result = await runCli([
    'update-phase',
    '--run-dir',
    runDir,
    '--phase',
    'A1',
    '--status',
    'running',
    '--agent',
    'requirement-analyzer',
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = await runCli([
    'update-phase',
    '--run-dir',
    runDir,
    '--phase',
    'A1',
    '--status',
    'passed',
    '--agent',
    'requirement-analyzer',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const events = readAudit(runDir);
  assert.deepEqual(
    events.map((event) => event['event']),
    ['phase_started', 'phase_finished'],
  );
  assert.equal(events[0]['agent'], 'requirement-analyzer');
  assert.equal(events[1]['status'], 'passed');
});

test('emit event command records module', async (t) => {
  const { runDir } = await makeRun(t);
  const result = await runCli([
    'emit-event',
    '--run-dir',
    runDir,
    '--event',
    'module_started',
    '--phase',
    'A6',
    '--agent',
    'module-case-designer',
    '--module',
    'order',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const event = readAudit(runDir)[0];
  assert.equal(event['module'], 'order');
});

test('emit event rejects unknown kind', async (t) => {
  const { runDir } = await makeRun(t);
  const result = await runCli([
    'emit-event',
    '--run-dir',
    runDir,
    '--event',
    'nope',
    '--phase',
    'A1',
  ]);
  assert.equal(result.status, 2);
});

test('update module command records progress', async (t) => {
  const { runDir } = await makeRun(t);
  const result = await runCli([
    'update-module',
    '--run-dir',
    runDir,
    '--phase',
    'A6',
    '--module',
    'order',
    '--status',
    'running',
    '--agent',
    'module-case-designer',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const progress = (await readJson(
    join(runDir, 'artifacts', 'module-progress.json'),
  )) as Record<string, any>;
  assert.equal(progress['modules']['order']['status'], 'running');
  const events = readAudit(runDir);
  assert.equal(events[events.length - 1]['event'], 'module_started');
});

test('check gate emits gate event', async (t) => {
  const { runDir } = await makeRun(t);
  await runCli(['check-gate', '--run-dir', runDir, '--gate', 'G1']);
  const events = readAudit(runDir);
  assert.ok(
    events.some(
      (event) => event['event'] === 'gate_evaluated' && event['phase'] === 'A1',
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event['event'] === 'phase_finished' && event['phase'] === 'A1',
    ),
  );
});


test('concurrent update-phase writes stay serialized and valid', async (t) => {
  const { runDir } = await makeRun(t);
  const [a, b] = await Promise.all([
    runCli(['update-phase', '--run-dir', runDir, '--phase', 'A1', '--status', 'running']),
    runCli(['update-phase', '--run-dir', runDir, '--phase', 'A2', '--status', 'running']),
  ]);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as any;
  assert.equal(run.phases.A1.status, 'running');
  assert.equal(run.phases.A2.status, 'running');
  const starts = readAudit(runDir).filter((event) => event.event === 'phase_started');
  assert.equal(starts.length, 2);
});

test('update-phase and check-gate report a held run lock cleanly', async (t) => {
  const { runDir } = await makeRun(t);
  writeFileSync(join(runDir, '.lifecycle.lock'), 'held', 'utf8');

  const update = await runCli([
    'update-phase',
    '--run-dir',
    runDir,
    '--phase',
    'A1',
    '--status',
    'running',
    '--json',
  ]);
  assert.equal(update.status, 1);
  assert.equal(JSON.parse(update.stdout).error, 'locked');

  const gate = await runCli(['check-gate', '--gate', 'G1', '--run-dir', runDir]);
  assert.equal(gate.status, 1);
  assert.equal(JSON.parse(gate.stdout).error, 'locked');

  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as any;
  assert.equal(run.phases.A1.status, 'pending');
  assert.equal(existsSync(join(runDir, 'run.json')), true);
});
