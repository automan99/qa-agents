import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { appendEnvelope, createEnvelope, readEnvelopes, validateEnvelope } from '../envelope.js';
import { repoPath, tempDir } from './helpers.js';

test('creates, validates, appends and deduplicates envelopes', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  const envelope = createEnvelope({
    run_id: 'RUN-1', stage: 'A6', task_id: 'T1', kind: 'task',
    from_role: 'reducer', to_topic: 'case-designer', idempotency_key: 'A6:T1',
  });
  assert.deepEqual(validateEnvelope(envelope), []);
  assert.equal(appendEnvelope(run, envelope), 'appended');
  assert.equal(appendEnvelope(run, envelope), 'duplicate');
  assert.equal(readEnvelopes(run).length, 1);
  assert.ok(readFileSync(repoPath('schemas', 'agent-envelope.schema.json'), 'utf8').includes('envelope_id'));
});

test('createEnvelope fills deterministic defaults', async () => {
  const input = {
    run_id: 'RUN-1', stage: 'A6', task_id: 'T1', kind: 'task' as const,
    from_role: 'reducer', to_topic: 'case-designer',
  };
  const first = createEnvelope(input);
  const second = createEnvelope(input);
  assert.equal(first.envelope_id, second.envelope_id);
  assert.equal(first.idempotency_key, 'RUN-1:A6:T1:task');
  assert.equal(first.correlation_id, 'T1');
  assert.equal(first.attempt, 0);
  assert.equal(first.status, 'pending');
  assert.match(first.created_at, /Z$/);
  assert.match(first.content_hash ?? '', /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(validateEnvelope(first), []);
});

test('createEnvelope keeps caller supplied identity fields', async () => {
  const envelope = createEnvelope({
    run_id: 'RUN-1', stage: 'A6', task_id: 'T1', kind: 'result',
    from_role: 'worker', to_topic: 'reducer',
    envelope_id: 'E1', correlation_id: 'C1', attempt: 2, created_at: '2026-12-05T10:00:00Z',
  });
  assert.equal(envelope.envelope_id, 'E1');
  assert.equal(envelope.correlation_id, 'C1');
  assert.equal(envelope.attempt, 2);
  assert.equal(envelope.created_at, '2026-12-05T10:00:00Z');
});

test('validateEnvelope reports missing fields and bad kind', () => {
  const missing = validateEnvelope({});
  assert.ok(missing.length > 0);

  const envelope = createEnvelope({
    run_id: 'RUN-1', stage: 'A6', task_id: 'T1', kind: 'task',
    from_role: 'reducer', to_topic: 'case-designer',
  });
  assert.ok(validateEnvelope({ ...envelope, kind: 'made_up' }).length > 0);
});

test('readEnvelopes tolerates missing and malformed stores', async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(readEnvelopes(join(dir.path, 'missing-run')), []);

  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'logs'), { recursive: true });
  const envelope = createEnvelope({
    run_id: 'RUN-1', stage: 'A6', task_id: 'T1', kind: 'task',
    from_role: 'reducer', to_topic: 'case-designer',
  });
  writeFileSync(
    join(run, 'logs', 'envelopes.jsonl'),
    ['{not json', JSON.stringify(envelope), '[1,2]', ''].join('\n'),
    'utf8',
  );
  assert.deepEqual(readEnvelopes(run), [envelope]);
});
