import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { runAtdCli } from './cli.js'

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

const WORKER_SCRIPT_PATH = fileURLToPath(
  new URL('../workflows/worker.workflow.js', import.meta.url),
)

function taskIdOf(task) {
  if (task && typeof task === 'object' && task.task_id != null) {
    return String(task.task_id)
  }
  return String(task)
}

function parseJsonOutput(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    const first = trimmed.indexOf('{')
    const last = trimmed.lastIndexOf('}')
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(trimmed.slice(first, last + 1))
      } catch {}
    }
    return null
  }
}

async function runCliOrThrow(argv, signal) {
  const result = await runAtdCli(argv, signal)
  if (!result.ok) {
    const detail = String(result.stderr || result.stdout || '').trim()
    throw new Error(
      `ATD CLI ${argv[0]} 失败（退出码 ${result.exitCode}）：${detail}`,
    )
  }
  return result.stdout
}

function resultEnvelopeFor(task, value) {
  const now = new Date().toISOString()
  const baseId =
    (task && (task.envelope_id || task.task_id)) || `task-${now}`
  return {
    ...(task && typeof task === 'object' ? task : {}),
    envelope_id: `${baseId}-result`,
    task_id: `${taskIdOf(task)}-result`,
    kind: 'result',
    from_role: 'worker',
    to_topic: 'reducer',
    idempotency_key: `${(task && task.idempotency_key) || taskIdOf(task)}-result`,
    created_at: now,
    payload: value,
  }
}

/**
 * 通过 ATD CLI 队列驱动一个受控 worker pool。
 *
 * 流程：enqueue-task 入队 → createDispatchLoop 认领/执行 → complete-task 或
 * fail-task 回写结果。每个任务都用 worker.workflow.js 启动一个 agent。
 *
 * @param {any} ctx DSH 插件上下文（提供 workflowEngine）
 * @param {any} exec 工具执行上下文（提供 agent/signal）
 * @param {{
 *   run_dir: string,
 *   stage: string,
 *   tasks: unknown[],
 *   prompt: string,
 *   max_workers?: number,
 *   max_attempts?: number,
 *   lease_ms?: number,
 *   worker_id?: string,
 * }} args
 */
export async function runWorkerPool(ctx, exec, args) {
  const runDir = args?.run_dir
  const stage = args?.stage
  const prompt = args?.prompt
  if (!runDir) throw new Error('atd_run_case_workers 需要 run_dir。')
  if (!stage) throw new Error('atd_run_case_workers 需要 stage。')
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new Error('atd_run_case_workers 需要 prompt。')
  }
  if (!ctx?.workflowEngine?.start) {
    throw new Error('atd_run_case_workers 需要 workflowEngine。')
  }

  const envelopes = (Array.isArray(args.tasks) ? args.tasks : []).map(
    (task) => (typeof task === 'string' ? JSON.parse(task) : task),
  )
  const maxWorkers = Math.max(1, Math.floor(Number(args.max_workers) || 4))
  const maxAttempts = Math.max(1, Math.floor(Number(args.max_attempts) || 2))
  const leaseMs = Math.max(1, Math.floor(Number(args.lease_ms) || 900_000))
  const workerId = String(args.worker_id || `dsh-worker-${process.pid}`)
  const signal = exec?.signal
  const script = readFileSync(WORKER_SCRIPT_PATH, 'utf8')
  const tempDir = mkdtempSync(join(tmpdir(), 'atd-worker-pool-'))

  const writeEnvelope = (name, envelope) => {
    const file = join(tempDir, `${name}.json`)
    writeFileSync(file, JSON.stringify(envelope, null, 2), 'utf8')
    return file
  }

  try {
    for (const [index, envelope] of envelopes.entries()) {
      const input = writeEnvelope(`enqueue-${index}`, envelope)
      await runCliOrThrow(
        [
          'enqueue-task',
          '--run-dir',
          runDir,
          '--stage',
          stage,
          '--input',
          input,
        ],
        signal,
      )
    }

    const taskPrompt = (envelope) =>
      `${prompt}\n\n任务信封：\n${JSON.stringify(envelope, null, 2)}`

    // createDispatchLoop 只把任务标识传给 complete()，所以 worker 产出先暂存。
    const outputs = new Map()

    const outcome = await createDispatchLoop({
      maxWorkers,
      claim: async () => {
        const stdout = await runCliOrThrow(
          [
            'claim-task',
            '--run-dir',
            runDir,
            '--stage',
            stage,
            '--worker',
            workerId,
            '--lease-ms',
            String(leaseMs),
            '--json',
          ],
          signal,
        )
        const claimed = parseJsonOutput(stdout)
        return claimed && claimed.task_id != null ? claimed : null
      },
      runTask: async (envelope) => {
        const run = ctx.workflowEngine.start({
          script,
          meta: { name: 'atd-worker' },
          args: { envelope, prompt: taskPrompt(envelope) },
          parent: exec?.agent,
          signal,
        })
        try {
          const result = await run.result
          const value = result.value ?? null
          if (!value || value.status !== 'completed') {
            const detail = result.error ? `：${result.error}` : ''
            throw new Error(`worker 未完成${detail}`)
          }
          outputs.set(envelope, value)
          return value
        } finally {
          await run.dispose()
        }
      },
      complete: async (envelope) => {
        const value = outputs.get(envelope) || {
          status: 'completed',
          task_id: taskIdOf(envelope),
        }
        const result = resultEnvelopeFor(envelope, value)
        const output = writeEnvelope(
          `complete-${taskIdOf(envelope)}`,
          result,
        )
        await runCliOrThrow(
          [
            'complete-task',
            '--run-dir',
            runDir,
            '--stage',
            stage,
            '--id',
            taskIdOf(envelope),
            '--result',
            output,
          ],
          signal,
        )
      },
      fail: async (envelope, error) => {
        const message = error instanceof Error ? error.message : String(error)
        await runCliOrThrow(
          [
            'fail-task',
            '--run-dir',
            runDir,
            '--stage',
            stage,
            '--id',
            taskIdOf(envelope),
            '--error',
            message,
            '--max-attempts',
            String(maxAttempts),
          ],
          signal,
        )
      },
    })

    return {
      status: outcome.failed.length ? 'fail' : 'completed',
      stage,
      completed: outcome.completed.map(taskIdOf),
      failed: outcome.failed.map(taskIdOf),
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}
