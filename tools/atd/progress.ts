/** 记录按模块 fan-out 的进度。 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { isDict, loadJson, utcNow, writeJsonAtomic } from './common.js';
import { emitEvent } from './events.js';

type JsonObject = Record<string, unknown>;

function progressPath(runDir: string): string {
  return join(runDir, 'artifacts', 'module-progress.json');
}

export function loadModuleProgress(runDir: string): { modules: JsonObject } {
  const path = progressPath(runDir);
  if (!existsSync(path)) return { modules: {} };
  const data = loadJson(path);
  const modules = data['modules'];
  return { modules: isDict(modules) ? modules : {} };
}

export function updateModule(
  runDir: string,
  phase: string,
  module: string,
  status: string,
  options: { agent?: string | null } = {},
): JsonObject {
  const data = loadModuleProgress(runDir);
  const existing = data.modules[module];
  const entry: JsonObject = {
    ...(isDict(existing) ? existing : {}),
    phase,
    status,
  };
  if (status === 'running') {
    if (!('started_at' in entry)) entry['started_at'] = utcNow();
  } else if (status === 'passed' || status === 'failed') {
    if (!('finished_at' in entry)) entry['finished_at'] = utcNow();
  }
  data.modules[module] = entry;
  writeJsonAtomic(progressPath(runDir), data);
  const event = status === 'running' ? 'module_started' : 'module_finished';
  emitEvent(runDir, event, {
    phase,
    module,
    agent: options.agent,
    status,
  });
  return entry;
}
