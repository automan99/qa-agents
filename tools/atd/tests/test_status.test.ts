import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { appendEvent } from '../audit.js';
import { answerDecision, askDecision } from '../decisions.js';
import { openReview, markReviewItem } from '../hitl.js';
import { initRun } from '../init_run.js';
import { updateModule } from '../progress.js';
import { recordGate, updatePhase } from '../run_state.js';
import { buildRunStatus } from '../status.js';
import { tempDir } from './helpers.js';

async function makeRun(root: string): Promise<string> {
  const doc = join(root, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(root, '.atd'), 'P1', 'RUN-1', [doc]);
}

test('status from events phases and modules', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  updatePhase(runDir, 'A1', 'running');
  updatePhase(runDir, 'A1', 'passed');
  appendEvent(runDir, { event: 'phase_started', phase: 'A6' });
  writeFileSync(
    join(runDir, 'artifacts', 'module-plan.json'),
    JSON.stringify({ modules: { order: {}, payment: {} } }),
    'utf8',
  );
  updateModule(runDir, 'A6', 'order', 'passed');
  updateModule(runDir, 'A6', 'payment', 'running');
  const status = buildRunStatus(runDir);
  assert.equal(status['current_phase'], 'A6');
  assert.deepEqual(status['active_phases'], ['A6']);
  const progress = status['progress'] as Record<string, unknown>;
  assert.equal(progress['total_modules'], 2);
  assert.equal(progress['finished_modules'], 1);
  assert.deepEqual(progress['running_modules'], ['payment']);
});

test('finished phase is not active', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  appendEvent(runDir, { event: 'phase_started', phase: 'A1' });
  appendEvent(runDir, { event: 'phase_finished', phase: 'A1' });
  const status = buildRunStatus(runDir);
  assert.deepEqual(status['active_phases'], []);
  assert.equal(status['current_phase'], null);
});

test('parallel phases are listed', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  appendEvent(runDir, { event: 'phase_started', phase: 'A6' });
  appendEvent(runDir, { event: 'phase_started', phase: 'A7' });
  const status = buildRunStatus(runDir);
  assert.deepEqual(status['active_phases'], ['A6', 'A7']);
  assert.equal(status['current_phase'], 'A7');
});

test('malformed events do not crash', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  const path = join(runDir, 'logs', 'audit.jsonl');
  mkdirSync(join(runDir, 'logs'), { recursive: true });
  writeFileSync(path, '{bad\n', 'utf8');
  const status = buildRunStatus(runDir);
  assert.equal(status['current_phase'], null);
  assert.deepEqual(status['active_phases'], []);
});

test('invalid utf8 events do not crash', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  const path = join(runDir, 'logs', 'audit.jsonl');
  mkdirSync(join(runDir, 'logs'), { recursive: true });
  const prefix = Buffer.from(
    '{"event": "phase_started", "phase": "A6", "message": "',
    'utf8',
  );
  writeFileSync(path, Buffer.concat([prefix, Buffer.from([0xe4, 0xb8])]));
  const status = buildRunStatus(runDir);
  assert.equal(status['current_phase'], null);
  assert.deepEqual(status['active_phases'], []);
  assert.equal(status['last_event_at'], null);
});

test('missing progress files are zero', async (t) => {
  const dir = await tempDir(t);
  const status = buildRunStatus(await makeRun(dir.path));
  assert.deepEqual(status['progress'], {
    total_modules: 0,
    finished_modules: 0,
    running_modules: [],
  });
});

test('pending decisions from conflicts and gates', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  writeFileSync(
    join(runDir, 'artifacts', 'conflict-ir.json'),
    JSON.stringify({
      conflicts: [{ id: 'C1', description: 'R-07 vs R-09', status: 'open' }],
    }),
    'utf8',
  );
  writeFileSync(
    join(runDir, 'gates', 'rule-conflicts.json'),
    JSON.stringify({ status: 'fail', conflicts: ['mandatory weakened'] }),
    'utf8',
  );
  appendEvent(runDir, {
    event: 'decision_required',
    phase: 'A1',
    message: 'confirm R-07',
  });
  const status = buildRunStatus(runDir);
  const decisions = status['pending_decisions'] as Array<Record<string, unknown>>;
  assert.deepEqual(
    decisions.map((decision) => decision['source']),
    ['event', 'conflict_ir', 'rule_conflicts'],
  );
});

test('legacy run without events', async (t) => {
  const dir = await tempDir(t);
  const status = buildRunStatus(await makeRun(dir.path));
  assert.equal(status['current_phase'], null);
  assert.equal(status['last_event_at'], null);
});

test('structured decisions replace legacy pending', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const open = buildRunStatus(runDir);
  assert.equal((open['decisions'] as unknown[]).length, 1);
  assert.deepEqual(open['decision_errors'], []);
  assert.equal((open['pending_decisions'] as unknown[]).length, 0);

  answerDecision(runDir, decision.decision_id, { optionId: 'yes', via: 'cli' });
  const answered = buildRunStatus(runDir);
  assert.equal(
    (answered['decisions'] as Array<Record<string, unknown>>)[0]['status'],
    'answered',
  );
  assert.equal((answered['pending_decisions'] as unknown[]).length, 0);
});

test('legacy events without decision_id still count', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  appendEvent(runDir, {
    event: 'decision_required', phase: 'A1', message: 'legacy',
  });
  const status = buildRunStatus(runDir);
  assert.equal((status['pending_decisions'] as unknown[]).length, 1);
  assert.deepEqual(status['decisions'], []);
});

test('events with decision_id are not duplicated', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const status = buildRunStatus(runDir);
  assert.equal((status['pending_decisions'] as unknown[]).length, 0);
});

test('corrupt decision files are reported', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  mkdirSync(join(runDir, 'decisions'), { recursive: true });
  writeFileSync(join(runDir, 'decisions', 'DEC-BAD.json'), '{bad', 'utf8');
  const status = buildRunStatus(runDir);
  assert.equal((status['decision_errors'] as unknown[]).length, 1);
});

test('status includes hitl, active reviews, and pending count', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  writeFileSync(
    join(runDir, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      schema_version: '2.0',
      test_cases: [{ case_id: 'TC-001', title: 'A' }],
    }),
    'utf8',
  );
  recordGate(runDir, 'G4', 'pass');
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'x' });
  const status = buildRunStatus(runDir);
  assert.equal((status['hitl'] as any).cases, true);
  assert.equal((status['reviews'] as any[]).length, 1);
  assert.equal((status['pending_reviews'] as any[])[0].mark_count, 1);
  assert.equal(status['current_phase'], 'A8');
});

test('status reports corrupt review files without crashing', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  mkdirSync(join(runDir, 'reviews'), { recursive: true });
  writeFileSync(join(runDir, 'reviews', 'REV-bad.json'), '{bad', 'utf8');
  const status = buildRunStatus(runDir);
  assert.equal((status['reviews'] as unknown[]).length, 0);
  assert.equal((status['review_errors'] as unknown[]).length, 1);
});
