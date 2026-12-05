import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appendEvent, readEvents } from '../audit.js';
import { EVENT_KINDS, emitEvent } from '../events.js';
import { tempDir } from './helpers.js';

test('emit event writes typed record', async (t) => {
  const dir = await tempDir(t);
  const record = emitEvent(dir.path, 'module_started', {
    phase: 'A6',
    agent: 'module-case-designer',
    module: 'order',
  });
  assert.equal(record['event'], 'module_started');
  assert.equal(record['phase'], 'A6');
  assert.equal(record['module'], 'order');
  assert.ok('timestamp' in record);
  assert.deepEqual(readEvents(dir.path), [record]);
});

test('emit event rejects unknown event', async (t) => {
  const dir = await tempDir(t);
  assert.throws(() => emitEvent(dir.path, 'made_up', { phase: 'A1' }), /未知事件类型/);
});

test('emit event omits none fields', async (t) => {
  const dir = await tempDir(t);
  const record = emitEvent(dir.path, 'phase_started', { phase: 'A1' });
  assert.ok(!('agent' in record));
  assert.ok(!('module' in record));
});

test('append event returns record', async (t) => {
  const dir = await tempDir(t);
  const record = appendEvent(dir.path, { event: 'x' });
  assert.equal(record['event'], 'x');
  assert.ok('timestamp' in record);
});

test('event kinds are exact', () => {
  assert.deepEqual(
    [...EVENT_KINDS].sort(),
    [
      'artifact_written',
      'decision_required',
      'decision_resolved',
      'gate_evaluated',
      'module_finished',
      'module_started',
      'phase_finished',
      'phase_started',
      'review_cancelled',
      'review_item_marked',
      'review_item_unmarked',
      'review_opened',
      'review_reopened',
      'review_submitted',
    ],
  );
});
