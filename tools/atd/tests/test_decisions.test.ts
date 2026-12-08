import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { readEvents } from '../audit.js';
import {
  DecisionError,
  answerDecision,
  askDecision,
  buildDecisionNotification,
  cancelDecision,
  consumeDecision,
  decisionPath,
  getDecision,
  listDecisions,
  validateDecisionId,
  validateDecisionRecord,
} from '../decisions.js';
import { initRun } from '../init_run.js';
import { repoPath, tempDir } from './helpers.js';

function sample(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: '1.0',
    decision_id: 'DEC-A1-20261205T101500Z-1a2b',
    run_id: 'RUN-1',
    project_id: 'P1',
    phase: 'A1',
    agent: 'requirement-analyzer',
    kind: 'clarify',
    question: 'R-07 的退款时限？',
    context: null,
    options: [
      { id: '7d', label: '7 天' },
      { id: '15d', label: '15 天' },
    ],
    allow_custom: true,
    blocking: true,
    dedupe_key: null,
    source_refs: [{ artifact: 'conflict-ir.json', ref: 'CF-003' }],
    status: 'open',
    answer: null,
    answered_via: null,
    answered_by: null,
    created_at: '2026-12-05T10:15:00Z',
    answered_at: null,
    expires_at: null,
    consumed_at: null,
    ...overrides,
  };
}

test('accepts a valid open decision', () => {
  const record = validateDecisionRecord(sample());
  assert.equal(record.decision_id, 'DEC-A1-20261205T101500Z-1a2b');
});

test('rejects duplicate option ids', () => {
  const record = sample({
    options: [{ id: 'x', label: 'X' }, { id: 'x', label: 'Y' }],
  });
  assert.throws(
    () => validateDecisionRecord(record),
    (error: unknown) =>
      error instanceof DecisionError && error.code === 'invalid_request',
  );
});

test('rejects answered without answer', () => {
  assert.throws(
    () => validateDecisionRecord(sample({ status: 'answered' })),
    DecisionError,
  );
});

test('rejects bad decision ids', () => {
  assert.throws(() => validateDecisionId('DEC-../x'), DecisionError);
  assert.throws(() => validateDecisionId('nope'), DecisionError);
  assert.equal(
    decisionPath('/tmp/run', 'DEC-A1-20261205T101500Z-1a2b'),
    '/tmp/run/decisions/DEC-A1-20261205T101500Z-1a2b.json',
  );
});

test('decision schema is valid JSON and pins the id fields', () => {
  const schema = JSON.parse(
    readFileSync(repoPath('schemas/decision-record.schema.json'), 'utf8'),
  ) as { $id: string; required: string[] };
  assert.equal(schema.$id, 'decision-record.schema.json');
  assert.ok(schema.required.includes('decision_id'));
  assert.ok(schema.required.includes('status'));
});

async function makeRun(
  t: { after: (fn: () => void) => void },
): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
}

test('ask creates a record and a decision_required event', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1',
    agent: 'requirement-analyzer',
    kind: 'clarify',
    question: 'R-07 的退款时限？',
    options: [{ id: '7d', label: '7 天' }],
    allowCustom: true,
  });
  assert.equal(decision.status, 'open');
  assert.equal(decision.run_id, 'RUN-1');
  const events = readEvents(runDir);
  assert.equal(events.at(-1)?.['event'], 'decision_required');
  assert.equal(events.at(-1)?.['decision_id'], decision.decision_id);
});

test('dedupe key returns the existing open decision', async (t) => {
  const runDir = await makeRun(t);
  const first = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q', dedupeKey: 'A1:cf:1',
    allowCustom: true,
  });
  const second = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q2', dedupeKey: 'A1:cf:1',
    allowCustom: true,
  });
  assert.equal(second.decision_id, first.decision_id);
  assert.equal(listDecisions(runDir).items.length, 1);
});

test('confirm without options or custom is rejected', async (t) => {
  const runDir = await makeRun(t);
  assert.throws(
    () => askDecision(runDir, {
      phase: 'A5', kind: 'confirm', question: '继续？',
    }),
    (error: unknown) =>
      error instanceof DecisionError && error.code === 'invalid_request',
  );
});

test('clarify and choose without options or custom are rejected', async (t) => {
  const runDir = await makeRun(t);
  for (const kind of ['clarify', 'choose'] as const) {
    assert.throws(
      () => askDecision(runDir, { phase: 'A1', kind, question: 'Q' }),
      (error: unknown) =>
        error instanceof DecisionError &&
        error.code === 'invalid_request' &&
        /选项或允许自由文本/.test(error.message),
    );
  }
});

test('list filters, cancel, corrupt files', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  assert.equal(listDecisions(runDir, { status: 'open' }).items.length, 1);
  const cancelled = cancelDecision(runDir, decision.decision_id, 'run aborted');
  assert.equal(cancelled.status, 'cancelled');
  mkdirSync(join(runDir, 'decisions'), { recursive: true });
  writeFileSync(join(runDir, 'decisions', 'DEC-BAD.json'), '{bad', 'utf8');
  const listed = listDecisions(runDir, { status: 'all' });
  assert.equal(listed.errors.length, 1);
});

test('expired decisions are reported as expired', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
    expiresAt: '2000-01-01T00:00:00Z',
  });
  assert.equal(getDecision(runDir, decision.decision_id).status, 'expired');
});

test('unknown decision id throws unknown_decision', async (t) => {
  const runDir = await makeRun(t);
  assert.throws(
    () => getDecision(runDir, 'DEC-MISSING'),
    (error: unknown) =>
      error instanceof DecisionError && error.code === 'unknown_decision',
  );
});

test('option answer derives text and is idempotent', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'choose', question: '选一个',
    options: [{ id: '7d', label: '7 天' }, { id: '15d', label: '15 天' }],
  });
  const first = answerDecision(runDir, decision.decision_id, {
    optionId: '7d', via: 'cli',
  });
  assert.equal(first.ok, true);
  assert.deepEqual(first.decision?.answer, {
    option_id: '7d', text: '7 天', custom: null,
  });
  assert.equal(first.decision?.answered_via, 'cli');
  const retry = answerDecision(runDir, decision.decision_id, {
    optionId: '7d', via: 'console',
  });
  assert.equal(retry.ok, true);
  const conflict = answerDecision(runDir, decision.decision_id, {
    optionId: '15d', via: 'console',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, 'already_answered');
  assert.equal(conflict.decision?.answer?.option_id, '7d');
});

test('custom answers require allow_custom', async (t) => {
  const runDir = await makeRun(t);
  const strict = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const denied = answerDecision(runDir, strict.decision_id, {
    custom: '其他', via: 'cli',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'invalid_option');

  const free = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q2', allowCustom: true,
  });
  const accepted = answerDecision(runDir, free.decision_id, {
    custom: '7 天', via: 'console',
  });
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.decision?.answer, {
    option_id: null, text: '7 天', custom: '7 天',
  });
});

test('expired decisions cannot be answered', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'confirm', question: '继续？',
    options: [{ id: 'yes', label: '是' }, { id: 'no', label: '否' }],
    expiresAt: '2000-01-01T00:00:00Z',
  });
  const result = answerDecision(runDir, decision.decision_id, {
    optionId: 'yes', via: 'cli',
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'expired');
});

test('notification text names the decision and answer', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q', allowCustom: true,
  });
  const result = answerDecision(runDir, decision.decision_id, {
    custom: '7 天', via: 'console',
  });
  assert.equal(result.ok, true);
  const text = buildDecisionNotification(result.decision as never);
  assert.ok(text.includes(decision.decision_id));
  assert.ok(text.includes('7 天'));
  assert.ok(text.includes('RUN-1'));
});

test('missing socket env means notified false', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q', allowCustom: true,
  });
  const result = answerDecision(runDir, decision.decision_id, {
    custom: 'x', via: 'console',
  });
  assert.equal(result.notified, false);
});

test('consume records when the session reads an answered decision', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const answered = answerDecision(runDir, decision.decision_id, {
    optionId: 'yes', via: 'cli',
  });
  assert.equal(answered.ok, true);
  const consumed = consumeDecision(runDir, decision.decision_id, 'session');
  assert.ok(consumed.consumed_at);
});
