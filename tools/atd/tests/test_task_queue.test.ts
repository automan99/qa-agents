import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { createEnvelope } from '../envelope.js';
import { claimTask, completeTask, enqueueTask, failTask, listTasks } from '../task_queue.js';
import { reduceStage } from '../reducer.js';
import { tempDir } from './helpers.js';

function task(id: string) {
  return createEnvelope({ run_id: 'RUN-1', stage: 'A6', task_id: id, kind: 'task', from_role: 'r', to_topic: 't', idempotency_key: id });
}

test('claims are unique and lease expiry allows reclaim', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  for (const id of ['T1', 'T2', 'T3']) enqueueTask(run, task(id));
  const first = claimTask(run, 'A6', { workerId: 'w1', leaseMs: 60_000 });
  const second = claimTask(run, 'A6', { workerId: 'w2', leaseMs: 60_000 });
  assert.ok(first && second);
  assert.notEqual(first!.task_id, second!.task_id);
  assert.equal(claimTask(run, 'A6', { workerId: 'w3', leaseMs: 60_000 })?.task_id, 'T3');
  assert.equal(claimTask(run, 'A6', { workerId: 'w4', leaseMs: 60_000 }), null);

  enqueueTask(run, task('T4'));
  const leased = claimTask(run, 'A6', { workerId: 'w5', leaseMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const reclaimed = claimTask(run, 'A6', { workerId: 'w6', leaseMs: 60_000 });
  assert.equal(reclaimed?.task_id, 'T4');
  assert.equal(reclaimed?.attempt, leased!.attempt + 1);
});

test('duplicate enqueue is idempotent and dead tasks fail the stage', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  assert.equal(enqueueTask(run, task('T1')), 'enqueued');
  assert.equal(enqueueTask(run, task('T1')), 'duplicate');
  const claimed = claimTask(run, 'A6', { workerId: 'w1', leaseMs: 60_000 });
  assert.ok(claimed);
  assert.equal(failTask(run, 'A6', claimed!.task_id, 'boom', 1), 'dead');
  assert.deepEqual(listTasks(run, 'A6').dead, [claimed!.task_id]);
  assert.equal(reduceStage(run, 'A6', [claimed!.task_id]).status, 'failed');
});

test('all complete means ready', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  enqueueTask(run, task('T1'));
  const claimed = claimTask(run, 'A6', { workerId: 'w1', leaseMs: 60_000 })!;
  completeTask(run, 'A6', claimed.task_id, { ...claimed, kind: 'result', task_id: 'T1-result', idempotency_key: 'T1-result' });
  assert.equal(reduceStage(run, 'A6', ['T1']).status, 'ready');
});
