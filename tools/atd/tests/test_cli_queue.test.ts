import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli, tempDir } from './helpers.js';

function envelope(taskId: string, overrides: Record<string, unknown> = {}) {
  return {
    envelope_id: `ENV-${taskId}`,
    run_id: 'RUN-1',
    stage: 'A6',
    task_id: taskId,
    kind: 'task',
    from_role: 'r',
    to_topic: 't',
    correlation_id: `C-${taskId}`,
    idempotency_key: taskId,
    attempt: 0,
    created_at: '2026-12-05T10:00:00Z',
    ...overrides,
  };
}

test('queue CLI round-trip reports blocked then claimed then ready', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  const input = join(dir.path, 'task.json');
  writeFileSync(input, JSON.stringify(envelope('T1')));

  const enqueued = await runCli([
    'enqueue-task',
    '--run-dir',
    run,
    '--stage',
    'A6',
    '--input',
    input,
  ]);
  assert.equal(enqueued.status, 0);

  const blocked = JSON.parse(
    (
      await runCli([
        'reduce-stage',
        '--run-dir',
        run,
        '--stage',
        'A6',
        '--expected',
        'T1',
        '--json',
      ])
    ).stdout,
  );
  assert.equal(blocked.status, 'blocked');

  const claimed = JSON.parse(
    (
      await runCli([
        'claim-task',
        '--run-dir',
        run,
        '--stage',
        'A6',
        '--worker',
        'w1',
        '--lease-ms',
        '60000',
        '--json',
      ])
    ).stdout,
  );
  assert.equal(claimed.task_id, 'T1');

  const listed = JSON.parse(
    (
      await runCli([
        'list-tasks',
        '--run-dir',
        run,
        '--stage',
        'A6',
        '--json',
      ])
    ).stdout,
  );
  assert.deepEqual(listed.claimed, ['T1']);

  const resultPath = join(dir.path, 'result.json');
  writeFileSync(
    resultPath,
    JSON.stringify(
      envelope('T1-result', {
        kind: 'result',
        from_role: 'w1',
        to_topic: 'reducer',
        idempotency_key: 'T1-result',
      }),
    ),
  );
  const completed = await runCli([
    'complete-task',
    '--run-dir',
    run,
    '--stage',
    'A6',
    '--id',
    'T1',
    '--result',
    resultPath,
  ]);
  assert.equal(completed.status, 0);

  const ready = JSON.parse(
    (
      await runCli([
        'reduce-stage',
        '--run-dir',
        run,
        '--stage',
        'A6',
        '--expected',
        'T1',
        '--json',
      ])
    ).stdout,
  );
  assert.equal(ready.status, 'ready');
  assert.deepEqual(ready.completed, ['T1']);
});

test('fail-task retries until max attempts then dead fails the stage', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  const input = join(dir.path, 'task.json');
  writeFileSync(input, JSON.stringify(envelope('T1')));
  assert.equal(
    (
      await runCli([
        'enqueue-task',
        '--run-dir',
        run,
        '--stage',
        'A6',
        '--input',
        input,
      ])
    ).status,
    0,
  );

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const claimed = JSON.parse(
      (
        await runCli([
          'claim-task',
          '--run-dir',
          run,
          '--stage',
          'A6',
          '--worker',
          'w1',
          '--lease-ms',
          '60000',
          '--json',
        ])
      ).stdout,
    );
    assert.equal(claimed.task_id, 'T1');
    const failed = await runCli([
      'fail-task',
      '--run-dir',
      run,
      '--stage',
      'A6',
      '--id',
      'T1',
      '--error',
      'boom',
      '--max-attempts',
      '2',
    ]);
    assert.equal(failed.status, 0);
    assert.equal(
      JSON.parse(failed.stdout).status,
      attempt === 0 ? 'retry' : 'dead',
    );
  }

  const reduction = JSON.parse(
    (
      await runCli([
        'reduce-stage',
        '--run-dir',
        run,
        '--stage',
        'A6',
        '--expected',
        'T1',
        '--json',
      ])
    ).stdout,
  );
  assert.equal(reduction.status, 'failed');
  assert.deepEqual(reduction.dead, ['T1']);
});

test('concurrent claim processes never claim the same task', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  const taskIds = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'];

  for (const taskId of taskIds) {
    const input = join(dir.path, `${taskId}.json`);
    writeFileSync(input, JSON.stringify(envelope(taskId)));
    const enqueued = await runCli([
      'enqueue-task',
      '--run-dir',
      run,
      '--stage',
      'A6',
      '--input',
      input,
    ]);
    assert.equal(enqueued.status, 0);
  }

  const claims = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      runCli([
        'claim-task',
        '--run-dir',
        run,
        '--stage',
        'A6',
        '--worker',
        `w${index}`,
        '--lease-ms',
        '60000',
        '--json',
      ]),
    ),
  );

  for (const claim of claims) assert.equal(claim.status, 0);
  const claimedIds = claims
    .map((claim) => JSON.parse(claim.stdout))
    .filter((task) => task !== null)
    .map((task) => task.task_id);

  assert.equal(claimedIds.length, taskIds.length);
  assert.equal(new Set(claimedIds).size, taskIds.length);
  assert.deepEqual([...claimedIds].sort(), taskIds);
});
