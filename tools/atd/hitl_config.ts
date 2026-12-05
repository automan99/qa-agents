/** 项目级人在环（HITL）配置的读写与校验。 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  isDict,
  loadJson,
  validateIdentifier,
  ValueError,
  writeJsonAtomic,
} from './common.js';

export type HitlStage = 'requirement' | 'strategy' | 'test_points' | 'cases';

export const HITL_STAGES: readonly HitlStage[] = [
  'requirement',
  'strategy',
  'test_points',
  'cases',
];

export interface HitlConfig {
  requirement: boolean;
  strategy: boolean;
  test_points: boolean;
  cases: boolean;
}

export const DEFAULT_HITL: Readonly<HitlConfig> = Object.freeze({
  requirement: false,
  strategy: false,
  test_points: false,
  cases: true,
});

export function hitlConfigPath(root: string, projectId: string): string {
  validateIdentifier(projectId, 'project_id');
  return join(root, 'projects', projectId, 'config.json');
}

function fail(message: string): never {
  throw new ValueError(message);
}

/** 校验并补全 `hitl` 子树；缺失字段回落默认值。 */
export function validateHitlConfig(value: unknown): HitlConfig {
  if (!isDict(value)) {
    fail('hitl 必须是对象');
  }
  const result: HitlConfig = { ...DEFAULT_HITL };
  for (const stage of HITL_STAGES) {
    if (!(stage in value)) continue;
    const entry = value[stage];
    if (typeof entry !== 'boolean') {
      fail(`hitl.${stage} 必须是布尔值`);
    }
    result[stage] = entry;
  }
  return result;
}

export function loadProjectHitl(
  root: string,
  projectId: string,
): { config: HitlConfig; exists: boolean; path: string } {
  const path = hitlConfigPath(root, projectId);
  if (!existsSync(path)) {
    return { config: { ...DEFAULT_HITL }, exists: false, path };
  }
  let data: Record<string, unknown>;
  try {
    data = loadJson(path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`${path}: ${message}`);
  }
  const raw = data['hitl'];
  if (raw === undefined) {
    return { config: { ...DEFAULT_HITL }, exists: true, path };
  }
  try {
    return { config: validateHitlConfig(raw), exists: true, path };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`${path}: ${message}`);
  }
}

export function ensureProjectHitlConfig(
  root: string,
  projectId: string,
): { config: HitlConfig; created: boolean; path: string } {
  const path = hitlConfigPath(root, projectId);
  if (existsSync(path)) {
    return { ...loadProjectHitl(root, projectId), created: false };
  }
  const config: HitlConfig = { ...DEFAULT_HITL };
  writeJsonAtomic(path, { version: 1, hitl: config });
  return { config, created: true, path };
}

export function saveProjectHitl(
  root: string,
  projectId: string,
  updates: Partial<HitlConfig>,
): HitlConfig {
  const path = hitlConfigPath(root, projectId);
  let data: Record<string, unknown> = { version: 1 };
  let current: HitlConfig = { ...DEFAULT_HITL };
  if (existsSync(path)) {
    try {
      data = loadJson(path);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(`${path}: ${message}`);
    }
    current = loadProjectHitl(root, projectId).config;
  }
  const next: HitlConfig = { ...current };
  for (const stage of HITL_STAGES) {
    if (!(stage in updates)) continue;
    const entry = (updates as Record<string, unknown>)[stage];
    if (typeof entry !== 'boolean') {
      fail(`${path}: hitl.${stage} 必须是布尔值`);
    }
    next[stage] = entry;
  }
  const version = typeof data['version'] === 'number' ? data['version'] : 1;
  writeJsonAtomic(path, { ...data, version, hitl: next });
  return next;
}
