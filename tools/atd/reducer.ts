/** 阶段 reducer：按预期任务集合判断分片是否齐备。 */
import { listTasks } from './task_queue.js';

export interface StageReduction {
  stage: string;
  status: 'ready' | 'blocked' | 'failed';
  completed: string[];
  pending: string[];
  claimed: string[];
  dead: string[];
  missing: string[];
}

/**
 * 归约一个阶段的任务状态。
 *
 * 只统计 `expectedTaskIds` 中的任务，避免残留的历史任务影响当前判定；
 * 任一预期任务进入 dead 或彻底缺失即 `failed`，仍有 pending/claimed 则
 * `blocked`，全部完成才 `ready`（分片部分失败时不得提前放行门禁）。
 */
export function reduceStage(
  runDir: string,
  stage: string,
  expectedTaskIds: string[],
): StageReduction {
  const tasks = listTasks(runDir, stage);
  const expected = [...new Set(expectedTaskIds)];

  const pendingSet = new Set(tasks.pending);
  const claimedSet = new Set(tasks.claimed);
  const doneSet = new Set(tasks.done);
  const deadSet = new Set(tasks.dead);

  const completed = expected.filter((id) => doneSet.has(id));
  const pending = expected.filter((id) => pendingSet.has(id));
  const claimed = expected.filter((id) => claimedSet.has(id));
  const dead = expected.filter((id) => deadSet.has(id));
  const missing = expected.filter(
    (id) =>
      !pendingSet.has(id) &&
      !claimedSet.has(id) &&
      !doneSet.has(id) &&
      !deadSet.has(id),
  );

  let status: StageReduction['status'];
  if (dead.length > 0 || missing.length > 0) {
    status = 'failed';
  } else if (pending.length > 0 || claimed.length > 0) {
    status = 'blocked';
  } else {
    status = 'ready';
  }

  return { stage, status, completed, pending, claimed, dead, missing };
}
