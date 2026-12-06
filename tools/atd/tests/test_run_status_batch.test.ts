import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { answerDecision, askDecision } from '../decisions.js';
import { initRun } from '../init_run.js';
import { recordGate, updatePhase } from '../run_state.js';
import { buildRunSignals } from '../status.js';
import { tempDir } from './helpers.js';

async function makeRun(
  root: string,
  project: string,
  runId: string,
): Promise<string> {
  const doc = join(root, `${project}-${runId}.md`);
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(root, '.atd'), project, runId, [doc]);
}

test('batch signals aggregate reviews, decisions, and failed gates', async (t) => {
  const dir = await tempDir(t);
  const a = await makeRun(dir.path, 'P1', 'RUN-1');
  updatePhase(a, 'A5', 'running');
  recordGate(a, 'G3', 'fail');
  askDecision(a, {
    id: 'DEC-D1',
    phase: 'A5',
    kind: 'clarify',
    question: '退款时限？',
    options: [{ id: 'yes', label: '是' }],
    blocking: true,
  });
  const b = await makeRun(dir.path, 'P2', 'RUN-2');
  updatePhase(b, 'A1', 'passed');

  const batch = buildRunSignals(join(dir.path, '.atd'));
  assert.deepEqual(batch.errors, []);
  assert.equal(batch.items.length, 2);
  const one = batch.items.find((item) => item.run_id === 'RUN-1');
  assert.equal(one?.failed_gates[0].gate, 'G3');
  assert.equal(one?.failed_gates[0].status, 'fail');
  assert.equal(one?.open_decisions[0].decision_id, 'DEC-D1');
  assert.equal(one?.current_phase, 'A5');
  assert.equal(one?.project_id, 'P1');
});

test('missing root and malformed run.json degrade without throwing', async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(buildRunSignals(join(dir.path, 'missing')), {
    items: [],
    errors: [],
  });
  const bad = join(dir.path, '.atd', 'projects', 'P1', 'runs', 'BAD');
  mkdirSync(bad, { recursive: true });
  writeFileSync(join(bad, 'run.json'), '{bad', 'utf8');
  const batch = buildRunSignals(join(dir.path, '.atd'));
  assert.deepEqual(batch.items, []);
  assert.ok(batch.errors.length > 0);
});

test('a corrupted run does not remove a healthy run from the batch', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path, 'P1', 'RUN-1');
  updatePhase(runDir, 'A1', 'running');
  const bad = join(dir.path, '.atd', 'projects', 'P1', 'runs', 'BAD');
  mkdirSync(bad, { recursive: true });
  writeFileSync(join(bad, 'run.json'), '{bad', 'utf8');

  const batch = buildRunSignals(join(dir.path, '.atd'));
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].run_id, 'RUN-1');
  assert.ok(batch.errors.some((error) => error.includes('BAD')));
});

test('answered decisions and passing gates do not count as todos', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path, 'P1', 'RUN-1');
  recordGate(runDir, 'G3', 'pass');
  const decision = askDecision(runDir, {
    id: 'DEC-D1',
    phase: 'A1',
    kind: 'clarify',
    question: '退款时限？',
    options: [{ id: 'yes', label: '是' }],
  });
  answerDecision(runDir, decision.decision_id, {
    optionId: 'yes',
    via: 'cli',
  });

  const batch = buildRunSignals(join(dir.path, '.atd'));
  const one = batch.items.find((item) => item.run_id === 'RUN-1');
  assert.deepEqual(one?.open_decisions, []);
  assert.deepEqual(one?.failed_gates, []);
});
