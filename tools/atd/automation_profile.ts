/** 自动化能力剖面：run.json 中的 capability_profile.automation 及其门禁映射。 */
import { join } from 'node:path';

import {
  isDict,
  loadJson,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { runLock } from './locking.js';

export type AutomationScope = 'full' | 'incremental';

export type AutomationProfileSource =
  | 'init-run'
  | 'plan-workflow'
  | 'derived'
  | 'migrate';

export interface AutomationProfile {
  enabled: boolean;
  scope: AutomationScope | 'off';
  scenes: string[];
  execution_adapter: string;
  profile_source: AutomationProfileSource;
}

const SCOPES = new Set(['off', 'full', 'incremental']);
const SOURCES = new Set([
  'init-run',
  'plan-workflow',
  'derived',
  'migrate',
]);

/** 校验并归一化 profile；非法输入以 ValueError 失败关闭。 */
function validateAutomationProfile(value: unknown): AutomationProfile {
  if (!isDict(value)) {
    throw new ValueError('automation profile 必须是对象');
  }
  const enabled = value['enabled'];
  if (typeof enabled !== 'boolean') {
    throw new ValueError('automation.enabled 必须是布尔值');
  }
  const scope = value['scope'];
  if (typeof scope !== 'string' || !SCOPES.has(scope)) {
    throw new ValueError(
      `automation.scope 无效：${String(scope)}（允许 off/full/incremental）`,
    );
  }
  const scenes = value['scenes'];
  if (
    !Array.isArray(scenes) ||
    scenes.some((scene) => typeof scene !== 'string')
  ) {
    throw new ValueError('automation.scenes 必须是字符串数组');
  }
  const executionAdapter = value['execution_adapter'];
  if (
    typeof executionAdapter !== 'string' ||
    executionAdapter.trim() === ''
  ) {
    throw new ValueError('automation.execution_adapter 不能为空');
  }
  const profileSource = value['profile_source'];
  if (typeof profileSource !== 'string' || !SOURCES.has(profileSource)) {
    throw new ValueError(
      `automation.profile_source 无效：${String(profileSource)}`,
    );
  }
  return {
    enabled,
    scope: scope as AutomationScope | 'off',
    scenes: [...scenes],
    execution_adapter: executionAdapter,
    profile_source: profileSource as AutomationProfileSource,
  };
}

/** 读取 run 的自动化剖面；缺省（或仅缺 automation）返回 null。 */
export function readAutomationProfile(
  run: Record<string, unknown>,
): AutomationProfile | null {
  const capabilityProfile = run['capability_profile'];
  if (!isDict(capabilityProfile)) return null;
  const automation = capabilityProfile['automation'];
  if (automation === undefined || automation === null) return null;
  return validateAutomationProfile(automation);
}

/** 在已持有 run_lock 时写入 profile；保留 capability_profile 的其他键。 */
function saveAutomationProfileLocked(
  runDir: string,
  profile: AutomationProfile,
): AutomationProfile {
  const runPath = join(runDir, 'run.json');
  const run = loadJson(runPath);
  const capabilityProfile = isDict(run['capability_profile'])
    ? { ...run['capability_profile'] }
    : {};
  capabilityProfile['automation'] = profile;
  run['capability_profile'] = capabilityProfile;
  writeJsonAtomic(runPath, run);
  return profile;
}

/** 校验并写入 run.json 的 capability_profile.automation。 */
export function writeAutomationProfile(
  runDir: string,
  profile: AutomationProfile,
): AutomationProfile {
  // 先校验再取锁：非法 profile 不应留下任何写入。
  const normalized = validateAutomationProfile(profile);
  return runLock(runDir, () =>
    saveAutomationProfileLocked(runDir, normalized),
  );
}

/** 缺少 profile 时按默认值补齐；已有 profile 原样返回（幂等）。 */
export function ensureAutomationProfile(
  runDir: string,
  defaults: {
    enabled: boolean;
    scope: AutomationScope;
    scenes?: string[];
    executionAdapter?: string;
    profileSource?: AutomationProfileSource;
  },
): AutomationProfile {
  return runLock(runDir, () => {
    const run = loadJson(join(runDir, 'run.json'));
    const existing = readAutomationProfile(run);
    if (existing !== null) return existing;
    const profile = validateAutomationProfile({
      enabled: defaults.enabled,
      scope: defaults.scope,
      scenes: defaults.scenes ?? ['common'],
      execution_adapter: defaults.executionAdapter ?? 'pytest-local',
      profile_source: defaults.profileSource ?? 'derived',
    });
    return saveAutomationProfileLocked(runDir, profile);
  });
}

/**
 * 生命周期门禁映射：full → E-G4/E-G5；incremental → E-C-G4/E-C-G5。
 * profile 缺失、disabled 或 scope=off 时保持现有行为（返回 null）。
 */
export function automationGateFor(
  profile: AutomationProfile | null,
  stage: 'approval' | 'publish',
): string | null {
  if (profile === null || !profile.enabled || profile.scope === 'off') {
    return null;
  }
  if (profile.scope === 'full') {
    return stage === 'approval' ? 'E-G4' : 'E-G5';
  }
  if (profile.scope === 'incremental') {
    return stage === 'approval' ? 'E-C-G4' : 'E-C-G5';
  }
  return null;
}
