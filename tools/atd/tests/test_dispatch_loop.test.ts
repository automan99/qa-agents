import assert from 'node:assert/strict';
import { test } from 'node:test';

// @ts-expect-error dispatch.js 是纯 JS，没有随附类型声明；运行时由 Node ESM 直接加载。
import { createDispatchLoop } from '../../../packaging/dsh/lib/dispatch.js';

test('dispatch loop respects maxWorkers and retries failed tasks', async () => {
  const queue = ['T1', 'T2', 'T3', 'T4', 'T5'];
  const runs = new Map<string, number>();
  let active = 0;
  let peak = 0;
  const result = await createDispatchLoop({
    maxWorkers: 2,
    claim: async () => queue.shift() ?? null,
    complete: async (task: string) => { /* recorded by createDispatchLoop */ },
    fail: async (task: string) => { queue.push(task); },
    runTask: async (task: string) => {
      active += 1; peak = Math.max(peak, active);
      const count = (runs.get(task) ?? 0) + 1; runs.set(task, count);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (task === 'T2' && count === 1) throw new Error('flaky');
      return { ok: true };
    },
  });
  assert.ok(peak <= 2);
  assert.equal(result.completed.length, 5);
  assert.equal(runs.get('T2'), 2);
  assert.deepEqual(result.completed.sort(), ['T1', 'T2', 'T3', 'T4', 'T5']);
});

test('dispatch loop reports tasks that never complete', async () => {
  const queue = ['T1'];
  const result = await createDispatchLoop({
    maxWorkers: 2,
    claim: async () => queue.shift() ?? null,
    complete: async () => {},
    fail: async () => {},
    runTask: async () => {
      throw new Error('permanent');
    },
  });
  assert.deepEqual(result.completed, []);
  assert.deepEqual(result.failed, ['T1']);
});
