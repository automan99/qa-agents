/** 从 run.json 与 module-progress.json 汇总阶段/模块的墙钟耗时。 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { isDict, loadJson } from './common.js';

export interface PhaseTiming {
  phase: string;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
}

export interface ModuleTiming extends PhaseTiming {
  module: string;
}

export interface TimingReport {
  run_id: string;
  dag: string;
  wall_ms: number;
  sum_phase_ms: number;
  overlap_ms: number;
  unattributed_ms: number;
  phases: PhaseTiming[];
  modules: ModuleTiming[];
}

function parseTime(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function timingOf(phase: string, record: Record<string, unknown>): PhaseTiming {
  const started = parseTime(record['started_at']);
  const finished = parseTime(record['finished_at']);
  const startedAt =
    typeof record['started_at'] === 'string' ? record['started_at'] : null;
  const finishedAt =
    typeof record['finished_at'] === 'string' ? record['finished_at'] : null;
  return {
    phase,
    status: typeof record['status'] === 'string' ? record['status'] : 'pending',
    started_at: startedAt,
    finished_at: finishedAt,
    duration_ms:
      started !== null && finished !== null
        ? Math.max(0, finished - started)
        : null,
  };
}

function loadPhaseRecords(run: Record<string, unknown>): PhaseTiming[] {
  const phases = run['phases'];
  if (!isDict(phases)) return [];
  const records: PhaseTiming[] = [];
  for (const [phase, info] of Object.entries(phases)) {
    if (!isDict(info)) continue;
    records.push(timingOf(phase, info));
  }
  return records;
}

function loadModuleRecords(runDir: string): ModuleTiming[] {
  const path = join(runDir, 'artifacts', 'module-progress.json');
  if (!existsSync(path)) return [];
  let data: Record<string, unknown>;
  try {
    data = loadJson(path);
  } catch {
    return [];
  }
  const modules = data['modules'];
  if (!isDict(modules)) return [];
  const records: ModuleTiming[] = [];
  for (const [module, info] of Object.entries(modules)) {
    if (!isDict(info)) continue;
    records.push({ module, ...timingOf(module, info) });
  }
  return records;
}

function duration(record: { duration_ms: number | null }): number {
  return record.duration_ms ?? 0;
}

export function buildTimingReport(runDir: string): TimingReport {
  const run = loadJson(join(runDir, 'run.json'));
  const phases = loadPhaseRecords(run);
  const modules = loadModuleRecords(runDir);

  const starts: number[] = [];
  const finishes: number[] = [];
  for (const record of [...phases, ...modules]) {
    if (record.started_at !== null) {
      const value = parseTime(record.started_at);
      if (value !== null) starts.push(value);
    }
    if (record.finished_at !== null) {
      const value = parseTime(record.finished_at);
      if (value !== null) finishes.push(value);
    }
  }

  const wallMs =
    starts.length > 0 && finishes.length > 0
      ? Math.max(0, Math.max(...finishes) - Math.min(...starts))
      : 0;
  const sumPhaseMs = phases.reduce((total, record) => total + duration(record), 0);
  const overlapMs = Math.max(0, sumPhaseMs - wallMs);
  const unattributedMs = Math.max(0, wallMs - (sumPhaseMs - overlapMs));

  return {
    run_id: typeof run['run_id'] === 'string' ? run['run_id'] : 'UNKNOWN',
    dag: typeof run['dag'] === 'string' ? run['dag'] : 'first-design',
    wall_ms: wallMs,
    sum_phase_ms: sumPhaseMs,
    overlap_ms: overlapMs,
    unattributed_ms: unattributedMs,
    phases,
    modules,
  };
}
