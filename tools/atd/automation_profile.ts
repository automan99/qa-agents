/** 自动化能力剖面：run.json 中的 capability_profile.automation 及其门禁映射。 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  isDict,
  loadJson,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { askDecision } from './decisions.js';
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

/**
 * 自动化产物族：这些产物的生命周期门禁只能走自动化门禁（E-G4/E-G5 或
 * E-C-G4/E-C-G5），绝不能复用设计/变更的 G4/G5/C-G4。
 * `outputs` 文件名用于拒绝已损坏但命名明确的产物。
 */
const AUTOMATION_ARTIFACT_TYPES = new Set([
  'automation_baseline_manifest',
  'automation_change_set',
  'automation_coverage_ir',
  'automation_design_ir',
  'automation_plan_incremental_ir',
  'automation_plan_ir',
  'automation_review_report',
  'code_manifest',
  'execution_report_ir',
  'flake_report_ir',
]);

/**
 * 自动化产物文件名 → 规范 artifact_type。文件名是工具平面的稳定锚：
 * 生命周期门禁按文件名归类，防止把 `code-manifest.json` 的 artifact_type
 * 改名后伪装成设计产物复用 G4/G5/C-G4。
 */
export const AUTOMATION_ARTIFACT_FILE_TYPES: Readonly<Record<string, string>> =
  Object.freeze({
    'automation-baseline-manifest.json': 'automation_baseline_manifest',
    'automation-change-set.json': 'automation_change_set',
    'automation-coverage-ir.json': 'automation_coverage_ir',
    'automation-design-ir.json': 'automation_design_ir',
    'automation-plan-incremental-ir.json': 'automation_plan_incremental_ir',
    'automation-plan-ir.json': 'automation_plan_ir',
    'automation-review-report.json': 'automation_review_report',
    'code-manifest.json': 'code_manifest',
    'execution-report-ir.json': 'execution_report_ir',
    'flake-report-ir.json': 'flake_report_ir',
  });

const AUTOMATION_ARTIFACT_FILES = new Set(
  Object.keys(AUTOMATION_ARTIFACT_FILE_TYPES),
);

/** 规范文件名对应的自动化 artifact_type；未知文件返回 null。 */
export function automationArtifactTypeForFile(
  fileName: string,
): string | null {
  return AUTOMATION_ARTIFACT_FILE_TYPES[fileName] ?? null;
}

/** 判断 artifact_type 是否属于自动化产物族。 */
export function isAutomationArtifactType(
  artifactType: string | null | undefined,
): boolean {
  return (
    typeof artifactType === 'string' &&
    AUTOMATION_ARTIFACT_TYPES.has(artifactType)
  );
}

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

export interface SetAutomationProfileOptions {
  /** 显式 --force：允许在已有自动化产物时禁用/降级，但必须记录决策。 */
  force?: boolean;
  forceReason?: string;
}

/**
 * 列出 run 中已存在的自动化产物文件（相对 artifacts/ 的文件名）。
 *
 * 以 artifact_type 为准；JSON 不可读时按命名 fail closed，避免损坏文件
 * 绕过冻结检查。
 */
export function automationArtifactFiles(runDir: string): string[] {
  const directory = join(runDir, 'artifacts');
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    return [];
  }
  const files: string[] = [];
  for (const name of readdirSync(directory).sort()) {
    if (!name.endsWith('.json')) continue;
    const declared = AUTOMATION_ARTIFACT_FILES.has(name);
    let artifactType: unknown = null;
    try {
      const data = loadJson(join(directory, name));
      artifactType = isDict(data) ? data['artifact_type'] : null;
    } catch {
      if (declared) files.push(name);
      continue;
    }
    if (declared || isAutomationArtifactType(artifactType as string | null)) {
      files.push(name);
    }
  }
  return files;
}

function profileRank(profile: AutomationProfile): number {
  if (!profile.enabled || profile.scope === 'off') return 0;
  return profile.scope === 'full' ? 2 : 1;
}

/**
 * 受控写入 automation profile：run 已有自动化产物时，禁用或降级必须先
 * 显式 `--force` 并记录一条决策，否则拒绝，防止静默绕过自动化门禁。
 */
export function setAutomationProfile(
  runDir: string,
  profile: AutomationProfile,
  options: SetAutomationProfileOptions = {},
): AutomationProfile {
  const normalized = validateAutomationProfile(profile);
  const run = loadJson(join(runDir, 'run.json'));
  const artifacts = automationArtifactFiles(runDir);
  const current = readAutomationProfile(run);
  const disabling = !normalized.enabled || normalized.scope === 'off';
  const downgrading =
    current !== null && profileRank(normalized) < profileRank(current);

  if (artifacts.length > 0 && (disabling || downgrading)) {
    if (options.force !== true) {
      throw new ValueError(
        'run 已存在自动化产物（' +
          artifacts.join(', ') +
          '），拒绝禁用或降级 automation profile；需 --force 并记录决策',
      );
    }
    // 先记录决策（askDecision 自己取锁），再写入 profile，避免重入死锁。
    askDecision(runDir, {
      phase: 'automation',
      kind: 'confirm',
      question:
        '已存在自动化产物，强制禁用/降级 automation profile：' +
        artifacts.join(', '),
      context: options.forceReason ?? null,
      allowCustom: true,
      blocking: false,
      dedupeKey: 'automation-profile-force-downgrade',
      sourceRefs: artifacts.map((name) => ({
        artifact_type: 'automation_artifact',
        path: `artifacts/${name}`,
      })),
    });
  }

  return writeAutomationProfile(runDir, normalized);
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
