/**
 * 文件任务队列：按 stage 的四态目录、CAS 认领、租约回收与重试/死信。
 *
 * 目录布局：`<runDir>/queue/<stage>/{pending,claimed,done,dead}/<task_id>.json`。
 * 文件以 `task_id` 命名（而非 `envelope_id`），保证 `reduceStage` 的 expected
 * 列表与目录内容可直接按文件名对齐。`envelope_id` 仅用于审计。
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { pyJsonDumps, validateIdentifier } from './common.js';
import { appendEnvelope, createEnvelope } from './envelope.js';
import type { AgentEnvelope } from './envelope.js';
import { runLock } from './locking.js';

type QueueState = 'pending' | 'claimed' | 'done' | 'dead';

/** 队列中的信封额外记录认领者，便于审计与回收。 */
interface QueueEnvelope extends AgentEnvelope {
  worker_id?: string | null;
}

const STATES: readonly QueueState[] = ['pending', 'claimed', 'done', 'dead'];
const JSON_SUFFIX = '.json';
const DEFAULT_MAX_ATTEMPTS = 3;

function queueRoot(runDir: string, stage: string): string {
  return join(runDir, 'queue', stage);
}

function stateDir(runDir: string, stage: string, state: QueueState): string {
  return join(queueRoot(runDir, stage), state);
}

function taskPath(
  runDir: string,
  stage: string,
  state: QueueState,
  taskId: string,
): string {
  return join(stateDir(runDir, stage, state), `${taskId}${JSON_SUFFIX}`);
}

function ensureDirs(runDir: string, stage: string): void {
  for (const state of STATES) {
    mkdirSync(stateDir(runDir, stage, state), { recursive: true });
  }
}

/** 列出目录内的任务文件名（已排序），目录缺失时返回空数组。 */
function listFileNames(directory: string): string[] {
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(JSON_SUFFIX))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function taskIdFromFileName(name: string): string {
  return name.slice(0, -JSON_SUFFIX.length);
}

function taskIdsIn(runDir: string, stage: string, state: QueueState): string[] {
  return listFileNames(stateDir(runDir, stage, state)).map(taskIdFromFileName);
}

function readTask(path: string): QueueEnvelope | null {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return null;
    }
    return data as QueueEnvelope;
  } catch {
    return null;
  }
}

function writeTask(path: string, task: QueueEnvelope): void {
  writeFileSync(path, pyJsonDumps(task) + '\n', 'utf8');
}

function hasTask(runDir: string, stage: string, taskId: string): boolean {
  return STATES.some((state) => existsSync(taskPath(runDir, stage, state, taskId)));
}

/**
 * 把已过期租约的任务从 claimed 移回 pending，并递增 attempt。
 *
 * 必须在 `runLock` 内调用；`lease_until` 缺失或非法的任务视为未过期，避免
 * 误回收仍在执行的任务。
 */
function reclaimExpired(
  runDir: string,
  stage: string,
  now: number,
): void {
  const claimedDir = stateDir(runDir, stage, 'claimed');
  const pendingDir = stateDir(runDir, stage, 'pending');
  for (const name of listFileNames(claimedDir)) {
    const from = join(claimedDir, name);
    const task = readTask(from);
    if (!task) continue;
    const leaseUntil =
      typeof task.lease_until === 'string' ? Date.parse(task.lease_until) : Number.NaN;
    if (!Number.isFinite(leaseUntil) || leaseUntil >= now) continue;

    const reclaimed: QueueEnvelope = {
      ...task,
      attempt: (task.attempt ?? 0) + 1,
      status: 'pending',
      lease_until: null,
      worker_id: null,
    };
    const to = join(pendingDir, name);
    try {
      renameSync(from, to);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    writeTask(to, reclaimed);
  }
}

/**
 * 入队一个任务信封；`task_id` 幂等。
 *
 * 任一状态目录已存在同名任务时返回 `duplicate`，不重复写队列文件或信封。
 */
export function enqueueTask(
  runDir: string,
  envelope: AgentEnvelope,
): 'enqueued' | 'duplicate' {
  const taskId = envelope.task_id;
  const stage = envelope.stage;
  validateIdentifier(taskId, 'task_id');
  validateIdentifier(stage, 'stage');

  if (hasTask(runDir, stage, taskId)) return 'duplicate';

  ensureDirs(runDir, stage);
  const path = taskPath(runDir, stage, 'pending', taskId);
  try {
    writeFileSync(path, pyJsonDumps(envelope) + '\n', { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'duplicate';
    throw error;
  }

  appendEnvelope(runDir, envelope);
  return 'enqueued';
}

/**
 * 认领一个 pending 任务；先回收过期租约，再按文件名顺序 CAS 认领。
 *
 * 认领在 `runLock` 内通过 `renameSync` 完成，跨进程安全：同一任务只会被
 * 一个 worker 拿到。没有可认领任务时返回 `null`。
 */
export function claimTask(
  runDir: string,
  stage: string,
  options: { workerId: string; leaseMs: number },
): AgentEnvelope | null {
  validateIdentifier(stage, 'stage');
  const leaseMs = Math.max(0, Math.floor(options.leaseMs));

  return runLock(runDir, () => {
    ensureDirs(runDir, stage);
    const now = Date.now();
    reclaimExpired(runDir, stage, now);

    const pendingDir = stateDir(runDir, stage, 'pending');
    const claimedDir = stateDir(runDir, stage, 'claimed');
    const deadDir = stateDir(runDir, stage, 'dead');

    for (const name of listFileNames(pendingDir)) {
      const from = join(pendingDir, name);
      const task = readTask(from);
      if (!task) {
        // 损坏的队列文件转入 dead，让 reducer 保持失败而不是永久阻塞。
        try {
          renameSync(from, join(deadDir, name));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        continue;
      }

      const to = join(claimedDir, name);
      try {
        renameSync(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }

      const claimed: QueueEnvelope = {
        ...task,
        status: 'claimed',
        worker_id: options.workerId,
        lease_until: new Date(now + leaseMs).toISOString(),
        attempt: task.attempt ?? 0,
      };
      writeTask(to, claimed);
      return claimed;
    }
    return null;
  });
}

/**
 * 完成任务：claimed 文件移入 done，并追加结果信封。
 *
 * 重复完成（文件已在 done）是幂等的；任务既不在 claimed 也不在 done 时抛错。
 */
export function completeTask(
  runDir: string,
  stage: string,
  taskId: string,
  result: AgentEnvelope,
): void {
  validateIdentifier(taskId, 'task_id');
  validateIdentifier(stage, 'stage');

  runLock(runDir, () => {
    ensureDirs(runDir, stage);
    const claimedPath = taskPath(runDir, stage, 'claimed', taskId);
    const donePath = taskPath(runDir, stage, 'done', taskId);

    if (existsSync(claimedPath)) {
      const task = readTask(claimedPath);
      renameSync(claimedPath, donePath);
      if (task) {
        writeTask(donePath, {
          ...task,
          status: 'done',
          lease_until: null,
          worker_id: null,
        });
      }
      return;
    }
    if (existsSync(donePath)) return;
    throw new Error(`任务不在 claimed 或 done 中：${taskId}`);
  });

  appendEnvelope(runDir, result);
}

interface FailOutcome {
  outcome: 'retry' | 'dead';
  attempt: number;
  task: QueueEnvelope | null;
}

/**
 * 失败一个已认领任务：未达 `maxAttempts` 时退回 pending 重试，否则进入 dead。
 *
 * 两种情况都会追加一条 error 信封用于审计。
 */
export function failTask(
  runDir: string,
  stage: string,
  taskId: string,
  error: string,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
): 'retry' | 'dead' {
  validateIdentifier(taskId, 'task_id');
  validateIdentifier(stage, 'stage');
  const limit = Math.max(1, Math.floor(maxAttempts) || 1);

  const outcome = runLock<FailOutcome>(runDir, () => {
    ensureDirs(runDir, stage);
    const claimedPath = taskPath(runDir, stage, 'claimed', taskId);
    const pendingPath = taskPath(runDir, stage, 'pending', taskId);
    const deadPath = taskPath(runDir, stage, 'dead', taskId);

    if (!existsSync(claimedPath)) {
      if (existsSync(deadPath)) {
        const dead = readTask(deadPath);
        return {
          outcome: 'dead',
          attempt: dead?.attempt ?? limit,
          task: dead,
        };
      }
      throw new Error(`任务不在 claimed 中：${taskId}`);
    }

    const task = readTask(claimedPath);
    if (!task) throw new Error(`任务信封损坏：${taskId}`);
    const attempt = (task.attempt ?? 0) + 1;
    const failed: QueueEnvelope = {
      ...task,
      attempt,
      lease_until: null,
      worker_id: null,
    };

    if (attempt >= limit) {
      failed.status = 'dead';
      renameSync(claimedPath, deadPath);
      writeTask(deadPath, failed);
      return { outcome: 'dead', attempt, task };
    }

    failed.status = 'pending';
    renameSync(claimedPath, pendingPath);
    writeTask(pendingPath, failed);
    return { outcome: 'retry', attempt, task };
  });

  const task = outcome.task;
  if (task) {
    const errorEnvelope = createEnvelope({
      run_id: task.run_id,
      stage,
      task_id: taskId,
      kind: 'error',
      from_role: task.to_topic ?? 'worker',
      to_topic: task.from_role ?? 'reducer',
      idempotency_key: `${task.idempotency_key ?? `${stage}:${taskId}`}:error:${outcome.attempt}`,
      attempt: outcome.attempt,
      status: outcome.outcome === 'dead' ? 'dead' : 'failed',
      causation_id: task.envelope_id ?? null,
    });
    appendEnvelope(runDir, { ...errorEnvelope, error } as unknown as AgentEnvelope);
  }

  return outcome.outcome;
}

/** 列出某阶段四个状态目录中的任务 ID（各自已排序）。 */
export function listTasks(
  runDir: string,
  stage: string,
): { pending: string[]; claimed: string[]; done: string[]; dead: string[] } {
  validateIdentifier(stage, 'stage');
  return {
    pending: taskIdsIn(runDir, stage, 'pending'),
    claimed: taskIdsIn(runDir, stage, 'claimed'),
    done: taskIdsIn(runDir, stage, 'done'),
    dead: taskIdsIn(runDir, stage, 'dead'),
  };
}
