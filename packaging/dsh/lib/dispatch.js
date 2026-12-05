/**
 * 受控本地 worker pool 的纯编排循环。
 *
 * 不依赖 DSH 运行时：claim/complete/fail/runTask 全部由调用方注入，
 * 因此本模块可以在普通 Node 进程里直接测试。
 *
 * 约定：
 * - claim() 返回一个任务标识；没有可认领任务时返回 null。
 * - runTask(task) 成功时调用 complete(task)；抛错时调用 fail(task, error)。
 * - fail() 可以把任务重新入队，循环会在后续轮次再次认领并重试。
 */

/**
 * 每次最多并行执行 maxWorkers 个任务，直到 claim 返回 null 且没有在途任务。
 *
 * @param {{
 *   claim: () => Promise<unknown> | unknown,
 *   complete: (task: unknown) => Promise<unknown> | unknown,
 *   fail: (task: unknown, error: unknown) => Promise<unknown> | unknown,
 *   runTask: (task: unknown) => Promise<unknown> | unknown,
 *   maxWorkers?: number,
 * }} options
 * @returns {Promise<{ completed: unknown[], failed: unknown[] }>}
 */
export async function createDispatchLoop({
  claim,
  complete,
  fail,
  runTask,
  maxWorkers = 4,
}) {
  const limit = Math.max(1, Math.floor(Number(maxWorkers) || 4))
  /** @type {unknown[]} */
  const completed = []
  /** @type {unknown[]} */
  const failed = []
  /** @type {Set<unknown>} */
  const failedSet = new Set()

  const runOne = async (task) => {
    try {
      await runTask(task)
      await complete(task)
      const failedIndex = failed.indexOf(task)
      if (failedIndex >= 0) failed.splice(failedIndex, 1)
      failedSet.delete(task)
      if (!completed.includes(task)) completed.push(task)
    } catch (error) {
      if (!failedSet.has(task)) {
        failedSet.add(task)
        failed.push(task)
      }
      const completedIndex = completed.indexOf(task)
      if (completedIndex >= 0) completed.splice(completedIndex, 1)
      await fail(task, error)
    }
  }

  for (;;) {
    /** @type {unknown[]} */
    const batch = []
    while (batch.length < limit) {
      const task = await claim()
      if (task == null) break
      batch.push(task)
    }
    if (batch.length === 0) break
    await Promise.all(batch.map(runOne))
  }

  return { completed, failed }
}
