import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  DecisionError,
  decisionPath,
  validateDecisionId,
  validateDecisionRecord,
} from '../decisions.js';
import { repoPath } from './helpers.js';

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
