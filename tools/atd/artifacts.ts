/** 工具平面命令与评估共用的产物加载逻辑。 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { loadJson } from './common.js';

/** 加载顶层产物 JSON，并合并重复的列表字段。 */
export function loadRunArtifacts(runDir: string): Record<string, Record<string, unknown>> {
  const artifacts: Record<string, Record<string, unknown>> = {};
  const directory = join(runDir, 'artifacts');
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    return artifacts;
  }
  const paths = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(directory, name))
    .sort();
  for (const path of paths) {
    let data: Record<string, unknown>;
    try {
      data = loadJson(path);
    } catch {
      continue;
    }
    const artifactType = data['artifact_type'];
    if (!artifactType || artifactType === 'traceability') continue;
    const key = String(artifactType);
    if (!(key in artifacts)) {
      artifacts[key] = data;
      continue;
    }
    const existing = artifacts[key];
    for (const [field, value] of Object.entries(data)) {
      if (Array.isArray(value) && Array.isArray(existing[field])) {
        (existing[field] as unknown[]).push(...value);
      }
    }
  }
  return artifacts;
}
