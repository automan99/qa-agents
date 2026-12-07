import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { answerDecision, askDecision } from '../decisions.js';
import { waitForDecisions, waitForEvent, waitForGate } from '../wait.js';
import { runCli, tempDir } from './helpers.js';

async function fixture(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<string> {
  const temp = await tempDir(t);
  mkdirSync(join(temp.path, 'logs'), { recursive: true });
  mkdirSync(join(temp.path, 'gates'), { recursive: true });
  writeFileSync(
    join(temp.path, 'run.json'),
    JSON.stringify({ run_id: 'RUN-1', project_id: 'p' }),
  );
  return temp.path;
}

function ask(
  runDir: string,
  id: string,
): ReturnType<typeof askDecision> {
  return askDecision(runDir, {
    id,
    phase: 'A1',
    kind: 'confirm',
    question: '继续吗？',
    options: [{ id: 'yes', label: '是' }],
  });
}

function answer(runDir: string, id: string): void {
  const result = answerDecision(runDir, id, {
    optionId: 'yes',
    via: 'cli',
  });
  assert.equal(result.ok, true);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

test('wait-for-decisions returns immediately when every decision is answered', async (t) => {
  const runDir = await fixture(t);
  ask(runDir, 'DEC-A');
  ask(runDir, 'DEC-B');
  answer(runDir, 'DEC-A');
  answer(runDir, 'DEC-B');
  const result = await waitForDecisions({
    runDir,
    ids: ['DEC-A', 'DEC-B'],
    timeoutMs: 500,
  });
  assert.equal(result.status, 'resolved');
  assert.deepEqual(
    result.status === 'resolved'
      ? result.decisions.map((item) => item.status)
      : [],
    ['answered', 'answered'],
  );
});

test('wait-for-decisions wakes only after all decisions are answered', async (t) => {
  const runDir = await fixture(t);
  ask(runDir, 'DEC-A');
  ask(runDir, 'DEC-B');
  const pending = waitForDecisions({
    runDir,
    ids: ['DEC-A', 'DEC-B'],
    timeoutMs: 2000,
    pollMs: 10,
  });
  setTimeout(() => answer(runDir, 'DEC-A'), 20);
  const first = await Promise.race([
    pending.then(() => 'resolved'),
    delay(200).then(() => 'still-waiting'),
  ]);
  assert.equal(first, 'still-waiting');
  answer(runDir, 'DEC-B');
  assert.equal((await pending).status, 'resolved');
});

test('wait-for-decisions times out while a decision stays open', async (t) => {
  const runDir = await fixture(t);
  ask(runDir, 'DEC-A');
  const result = await waitForDecisions({
    runDir,
    ids: ['DEC-A'],
    timeoutMs: 50,
    pollMs: 10,
  });
  assert.equal(result.status, 'timeout');
});

test('wait-for-decisions rejects unknown decision ids', async (t) => {
  const runDir = await fixture(t);
  ask(runDir, 'DEC-A');
  await assert.rejects(
    waitForDecisions({
      runDir,
      ids: ['DEC-A', 'DEC-MISSING'],
      timeoutMs: 500,
      pollMs: 10,
    }),
    /未知决策/,
  );
});

test('wait-for-decisions CLI exits 2 on timeout and 0 when resolved', async (t) => {
  const runDir = await fixture(t);
  ask(runDir, 'DEC-A');
  const timedOut = await runCli([
    'wait-for-decisions',
    '--run-dir',
    runDir,
    '--ids',
    'DEC-A',
    '--timeout',
    '1',
    '--poll-ms',
    '20',
    '--json',
  ]);
  assert.equal(timedOut.status, 2, timedOut.stderr);
  assert.equal(JSON.parse(timedOut.stdout).status, 'timeout');

  answer(runDir, 'DEC-A');
  const resolved = await runCli([
    'wait-for-decisions',
    '--run-dir',
    runDir,
    '--ids',
    'DEC-A',
    '--timeout',
    '5',
    '--json',
  ]);
  assert.equal(resolved.status, 0, resolved.stderr);
  assert.equal(JSON.parse(resolved.stdout).status, 'resolved');
});
