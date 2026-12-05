/** 持久化运行阶段与门禁状态。 */
import { join } from 'node:path';

import { loadJson, utcNow, writeJsonAtomic } from './common.js';

type JsonObject = Record<string, unknown>;

function loadRun(runDir: string): JsonObject {
  return loadJson(join(runDir, 'run.json'));
}

function saveRun(runDir: string, run: JsonObject): void {
  run['updated_at'] = utcNow();
  writeJsonAtomic(join(runDir, 'run.json'), run);
}

export function updatePhase(runDir: string, phase: string, status: string): JsonObject {
  const run = loadRun(runDir);
  const phases = (run['phases'] ??= {}) as JsonObject;
  const current = phases[phase];
  const info: JsonObject = {
    ...(typeof current === 'object' && current !== null && !Array.isArray(current)
      ? (current as JsonObject)
      : {}),
    status,
  };
  if (status === 'running') {
    if (!('started_at' in info)) info['started_at'] = utcNow();
  } else if (status === 'passed' || status === 'failed' || status === 'skipped') {
    if (!('finished_at' in info)) info['finished_at'] = utcNow();
  }
  phases[phase] = info;
  saveRun(runDir, run);
  return run;
}

export function recordGate(runDir: string, gate: string, status: string): JsonObject {
  const run = loadRun(runDir);
  const gates = (run['gates'] ??= {}) as JsonObject;
  gates[gate] = status;
  saveRun(runDir, run);
  return run;
}
