import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { waitForEvent, waitForGate } from '../wait.js';
import { runCli, tempDir } from './helpers.js';

async function fixture(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<string> {
  const temp = await tempDir(t);
  mkdirSync(join(temp.path, 'logs'), { recursive: true });
  mkdirSync(join(temp.path, 'gates'), { recursive: true });
  return temp.path;
}

test('wait-for-event returns immediately when the event already exists', async (t) => {
  const runDir = await fixture(t);
  appendFileSync(
    join(runDir, 'logs', 'audit.jsonl'),
    JSON.stringify({
      timestamp: '2026-12-07T00:00:00Z',
      event: 'waiver_approved',
      waiver_ids: ['WVR-1'],
    }) + '\n',
  );
  const result = await waitForEvent({
    runDir,
    event: 'waiver_approved',
    waiverId: 'WVR-1',
    timeoutMs: 500,
  });
  assert.equal(result.status, 'matched');
});

test('wait-for-event wakes when a matching event is appended', async (t) => {
  const runDir = await fixture(t);
  const pending = waitForEvent({
    runDir,
    event: 'waiver_approved',
    waiverId: 'WVR-1',
    timeoutMs: 2000,
    pollMs: 20,
  });
  setTimeout(() => {
    appendFileSync(
      join(runDir, 'logs', 'audit.jsonl'),
      JSON.stringify({
        timestamp: '2026-12-07T00:00:01Z',
        event: 'waiver_approved',
        waiver_ids: ['WVR-1'],
      }) + '\n',
    );
  }, 50);
  assert.equal((await pending).status, 'matched');
});

test('wait-for-event times out', async (t) => {
  const runDir = await fixture(t);
  const result = await waitForEvent({
    runDir,
    event: 'waiver_approved',
    timeoutMs: 50,
    pollMs: 10,
  });
  assert.equal(result.status, 'timeout');
});

test('wait-for-gate matches a passing gate file', async (t) => {
  const runDir = await fixture(t);
  writeFileSync(
    join(runDir, 'gates', 'G4.json'),
    JSON.stringify({ gate: 'G4', status: 'pass' }),
  );
  assert.equal(
    (
      await waitForGate({
        runDir,
        gate: 'G4',
        expect: 'pass',
        timeoutMs: 500,
      })
    ).status,
    'matched',
  );
});

test('wait-for-event CLI exits 2 on timeout and 0 on match', async (t) => {
  const runDir = await fixture(t);
  const timedOut = await runCli([
    'wait-for-event',
    '--run-dir',
    runDir,
    '--event',
    'waiver_approved',
    '--timeout',
    '1',
    '--poll-ms',
    '20',
    '--json',
  ]);
  assert.equal(timedOut.status, 2, timedOut.stderr);
  assert.equal(JSON.parse(timedOut.stdout).status, 'timeout');

  appendFileSync(
    join(runDir, 'logs', 'audit.jsonl'),
    JSON.stringify({
      timestamp: '2026-12-07T00:00:02Z',
      event: 'waiver_approved',
      waiver_ids: ['WVR-1'],
    }) + '\n',
  );
  const matched = await runCli([
    'wait-for-event',
    '--run-dir',
    runDir,
    '--event',
    'waiver_approved',
    '--waiver-id',
    'WVR-1',
    '--timeout',
    '5',
    '--json',
  ]);
  assert.equal(matched.status, 0, matched.stderr);
  assert.equal(JSON.parse(matched.stdout).status, 'matched');
});
