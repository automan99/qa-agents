import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { appendEvent, readEvents } from '../audit.js';
import { tempDir } from './helpers.js';

test('append and read', async (t) => {
  const dir = await tempDir(t);
  const runDir = dir.path;
  appendEvent(runDir, { event: 'run_started', phase: 'A1' });
  appendEvent(runDir, { event: 'gate_passed', gate: 'G1' });
  const events = readEvents(runDir);
  assert.equal(events.length, 2);
  assert.equal(events[0]['event'], 'run_started');
  assert.ok('timestamp' in events[0]);
});

test('malformed lines are skipped', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'logs', 'audit.jsonl');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir.path, 'logs'), { recursive: true });
  writeFileSync(
    path,
    '{bad json\n' + '{"event": "ok", "timestamp": "2026-12-04T10:00:00Z"}\n',
    'utf8',
  );
  const events = readEvents(dir.path);
  assert.deepEqual(events.map((event) => event['event']), ['ok']);
});

test('missing audit file returns empty', async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(readEvents(dir.path), []);
});
