/** A8 独立评审刷新后自动重跑 check-coverage + G4。 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

import type { ConsoleConfig } from './config.js';
import type { KeyedLock } from './keyedLock.js';
import type { WaiverToolInvoker } from './toolPlane.js';
import { appendWaiverAudit } from './waiverAudit.js';

export interface GateWatcherOptions {
  config: ConsoleConfig;
  invoke: WaiverToolInvoker;
  lock?: KeyedLock;
  intervalMs?: number;
  ttlMs?: number;
  now?: () => number;
}

interface WatcherMarker {
  run_dir: string;
  baseline: {
    review_report: string | null;
    review_obligations: string | null;
  };
  started_at: number;
  expires_at: number;
}

const DEFAULT_INTERVAL_MS = 5000;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

function watchersDir(stateDir: string): string {
  return join(stateDir, 'g4-watchers');
}

export function gateWatcherMarkerPath(
  stateDir: string,
  runDir: string,
): string {
  const key = createHash('sha256')
    .update(runDir, 'utf8')
    .digest('hex');
  return join(watchersDir(stateDir), `${key}.json`);
}

async function hashFile(path: string): Promise<string | null> {
  try {
    return createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  } catch {
    return null;
  }
}

function parseMarker(value: unknown): WatcherMarker | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const marker = value as Record<string, unknown>;
  const baseline = marker.baseline;
  if (
    typeof marker.run_dir !== 'string' ||
    typeof marker.started_at !== 'number' ||
    typeof marker.expires_at !== 'number' ||
    typeof baseline !== 'object' ||
    baseline === null
  ) {
    return null;
  }
  const base = baseline as Record<string, unknown>;
  return {
    run_dir: marker.run_dir,
    baseline: {
      review_report:
        typeof base.review_report === 'string'
          ? base.review_report
          : null,
      review_obligations:
        typeof base.review_obligations === 'string'
          ? base.review_obligations
          : null,
    },
    started_at: marker.started_at,
    expires_at: marker.expires_at,
  };
}

async function writeAtomic(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temp, path);
}

export class GateWatcher {
  private readonly stateDir: string;
  private readonly invoke: WaiverToolInvoker;
  private readonly lock?: KeyedLock;
  private readonly intervalMs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(options: GateWatcherOptions) {
    this.stateDir = options.config.stateDir;
    this.invoke = options.invoke;
    this.lock = options.lock;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  private async baseline(runDir: string): Promise<{
    review_report: string | null;
    review_obligations: string | null;
  }> {
    return {
      review_report: await hashFile(
        join(runDir, 'artifacts', 'review-report.json'),
      ),
      review_obligations: await hashFile(
        join(runDir, 'artifacts', 'review-obligations.json'),
      ),
    };
  }

  async register(runDir: string): Promise<void> {
    const dir = watchersDir(this.stateDir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const now = this.now();
    const marker: WatcherMarker = {
      run_dir: runDir,
      baseline: await this.baseline(runDir),
      started_at: now,
      expires_at: now + this.ttlMs,
    };
    await writeAtomic(
      gateWatcherMarkerPath(this.stateDir, runDir),
      marker,
    );
  }

  async tick(at: number = this.now()): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const dir = watchersDir(this.stateDir);
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        return;
      }
      for (const name of names) {
        if (!name.endsWith('.json')) {
          continue;
        }
        const file = join(dir, name);
        let marker: WatcherMarker | null = null;
        try {
          marker = parseMarker(
            JSON.parse(await readFile(file, 'utf8')) as unknown,
          );
        } catch {
          marker = null;
        }
        if (!marker) {
          await rm(file, { force: true });
          continue;
        }
        if (at >= marker.expires_at || !existsSync(marker.run_dir)) {
          await rm(file, { force: true });
          continue;
        }
        const current = await this.baseline(marker.run_dir);
        if (
          current.review_report === marker.baseline.review_report &&
          current.review_obligations === marker.baseline.review_obligations
        ) {
          continue;
        }
        const runDir = marker.run_dir;
        try {
          const execute = async () => {
            await this.invoke.checkCoverage(runDir);
            return this.invoke.checkGate(runDir, 'G4');
          };
          const gate = this.lock
            ? await this.lock.run(runDir, execute)
            : await execute();
          appendWaiverAudit(runDir, {
            action: 'gate_rechecked',
            trigger: 'a8_refreshed',
            gate: gate.gate,
            status: gate.status,
            result: gate.status === 'pass' ? 'ok' : 'error',
            error:
              gate.status === 'pass'
                ? null
                : gate.blockers.join('；'),
          });
          if (gate.status === 'pass') {
            await rm(file, { force: true });
          } else {
            await writeAtomic(file, {
              ...marker,
              baseline: current,
            });
          }
        } catch (error) {
          appendWaiverAudit(runDir, {
            action: 'gate_rechecked',
            trigger: 'a8_refreshed',
            status: 'error',
            result: 'error',
            error:
              error instanceof Error ? error.message : String(error),
          });
          // Wait for the next A8 refresh instead of retrying every tick.
          await writeAtomic(file, {
            ...marker,
            baseline: current,
          });
        }
      }
    } finally {
      this.running = false;
    }
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref();
  }

  stopAll(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
