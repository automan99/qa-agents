import type { ConsoleConfig } from './config.js';
import {
  runSignals,
  type RunSignalBatch,
  type RunSignalSummary,
} from './toolPlane.js';

export type TodoTone = 'normal' | 'warning' | 'danger';

export interface RunSignals {
  pendingReviews: number;
  openDecisions: number;
  failedGates: number;
  todoCount: number;
  tone: TodoTone;
  breakdown: { reviews: number; decisions: number; gates: number };
}

const CACHE_TTL_MS = 7_000;
const FAILURE_TTL_MS = 2_000;

interface CacheEntry {
  at: number;
  data: RunSignalBatch;
}

const cache = new Map<string, CacheEntry>();

export function signalsFor(summary: RunSignalSummary): RunSignals {
  const pendingReviews = summary.pending_reviews.length;
  const openDecisions = summary.open_decisions.length;
  const failedGates = summary.failed_gates.length;
  const todoCount = pendingReviews + openDecisions + failedGates;
  const blocked =
    failedGates > 0 ||
    summary.state === 'failed' ||
    summary.state === 'blocked';
  return {
    pendingReviews,
    openDecisions,
    failedGates,
    todoCount,
    tone: blocked ? 'danger' : todoCount > 0 ? 'warning' : 'normal',
    breakdown: {
      reviews: pendingReviews,
      decisions: openDecisions,
      gates: failedGates,
    },
  };
}

function toResult(data: RunSignalBatch): {
  map: Map<string, RunSignalSummary>;
  warnings: string[];
} {
  const map = new Map<string, RunSignalSummary>();
  for (const item of data.items) {
    map.set(`${item.project_id}/${item.run_id}`, item);
  }
  return { map, warnings: data.errors };
}

export async function loadRunSignals(
  config: ConsoleConfig,
): Promise<{ map: Map<string, RunSignalSummary>; warnings: string[] }> {
  const key = String(config.root);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached !== undefined) {
    const ttl = cached.data.errors.length > 0 ? FAILURE_TTL_MS : CACHE_TTL_MS;
    if (now - cached.at < ttl) {
      return toResult(cached.data);
    }
  }

  let data: RunSignalBatch;
  try {
    data = await runSignals(config);
  } catch (error) {
    data = {
      items: [],
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
  cache.set(key, { at: now, data });
  return toResult(data);
}

export function clearRunSignalCache(): void {
  cache.clear();
}
