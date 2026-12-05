/** 生命周期事务的跨进程文件锁（Node 版排他锁文件实现）。 */
import { closeSync, mkdirSync, openSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import { sleepSync } from './common.js';

export class LockTimeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LockTimeout';
  }
}

export interface RunLockOptions {
  timeout?: number;
  poll?: number;
}

type LockBody<T> = () => T;

function normalizeOptions(
  options: RunLockOptions | LockBody<unknown> | undefined,
): RunLockOptions {
  if (typeof options === 'function' || options === undefined) return {};
  return options;
}

/**
 * 限定在单个运行目录内的排他锁。
 *
 * 使用 `O_EXCL` 创建 `.lifecycle.lock`，释放时删除；等待时用
 * `Atomics.wait` 做短睡眠，避免忙等。
 */
export function runLock<T>(
  runDir: string,
  body: LockBody<T>,
  options?: RunLockOptions,
): T;
export function runLock<T>(
  runDir: string,
  options: RunLockOptions,
  body: LockBody<T>,
): T;
export function runLock<T>(
  runDir: string,
  second: RunLockOptions | LockBody<T>,
  third?: RunLockOptions | LockBody<T>,
): T {
  const body = typeof second === 'function' ? second : (third as LockBody<T>);
  const rawOptions = typeof second === 'function' ? third : second;
  const options = normalizeOptions(rawOptions);
  if (typeof body !== 'function') {
    throw new TypeError('runLock 需要回调函数');
  }
  const timeout = options.timeout ?? 10.0;
  const poll = options.poll ?? 0.02;

  mkdirSync(runDir, { recursive: true });
  const lockPath = join(runDir, '.lifecycle.lock');
  const deadline = Date.now() + timeout * 1000;

  let descriptor = -1;
  for (;;) {
    try {
      descriptor = openSync(lockPath, 'wx', 0o600);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) {
        throw new LockTimeout(`等待运行锁超时：${lockPath}`);
      }
      sleepSync(Math.max(1, poll * 1000));
    }
  }

  try {
    writeSync(descriptor, String(process.pid));
    return body();
  } finally {
    try {
      closeSync(descriptor);
    } catch {
      /* 描述符可能已关闭 */
    }
    try {
      unlinkSync(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
