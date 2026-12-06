/** 创建确定性运行目录和输入清单。 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  loadJson,
  sha256File,
  utcNow,
  validateIdentifier,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import type { AutomationScope } from './automation_profile.js';
import { askDecision } from './decisions.js';
import { runLock } from './locking.js';
import { loadVersions } from './versions.js';
import { ensureProjectHitlConfig } from './hitl_config.js';

/** 运行级保障范围：contract 允许 mock/契约证据，assurance 要求真实证据。 */
export type RunAssuranceScope = 'contract' | 'assurance';

export function validateAssuranceScope(value: unknown): RunAssuranceScope {
  if (value === 'contract' || value === 'assurance') return value;
  throw new ValueError(
    `assurance_scope 无效：${String(value)}（只允许 'contract' 或 'assurance'）`,
  );
}

export interface InitRunOptions {
  automation?: {
    enabled?: boolean;
    scope?: AutomationScope;
    scenes?: string[];
    executionAdapter?: string;
  };
  /** 缺省为 assurance；写入 run.json 顶层 `assurance_scope`。 */
  assuranceScope?: RunAssuranceScope;
}

export const DEFAULT_PHASES = [
  'A1', 'A2', 'A3', 'A4', 'A4.5', 'A5', 'A5.5', 'A6', 'A7', 'A7.5',
  'A8', 'A9',
];

export const CHANGE_PHASES = [
  'C1', 'C2', 'C3', 'C3.5', 'C4', 'C5', 'C5B', 'C6', 'C6B', 'C7',
];

export function defaultRunId(): string {
  const now = new Date();
  const iso = now.toISOString();
  const stamp = iso.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return 'RUN-' + stamp;
}

function fileExistsError(message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code: 'EEXIST' });
}

function notFoundError(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(path), { code: 'ENOENT' });
}

export function initRun(
  root: string,
  projectId: string,
  runId: string | null | undefined,
  docs: string[],
  dag = 'first-design',
  options: InitRunOptions = {},
): string {
  if (dag !== 'first-design' && dag !== 'change') {
    throw new Error(`不支持的 dag：${dag}`);
  }
  const validatedRunId = validateIdentifier(runId || defaultRunId(), 'run_id');
  const validatedProjectId = validateIdentifier(projectId, 'project_id');
  const versions = loadVersions();
  const runDir = join(root, 'projects', validatedProjectId, 'runs', validatedRunId);
  if (existsSync(runDir)) {
    throw fileExistsError(`运行目录已存在：${runDir}`);
  }

  // 先做只读校验（文档、项目 HITL 配置），再创建运行目录；
  // 否则非法配置会留下没有 run.json 的半创建目录，重试必然撞 EEXIST。
  const inputs: Array<Record<string, unknown>> = [];
  for (const doc of docs) {
    if (!existsSync(doc) || !statSync(doc).isFile()) {
      throw notFoundError(doc);
    }
    inputs.push({
      path: doc,
      name: doc.slice(doc.lastIndexOf('/') + 1),
      size: statSync(doc).size,
      sha256: sha256File(doc),
    });
  }

  const hitl = ensureProjectHitlConfig(root, validatedProjectId);

  for (const subdir of ['artifacts', 'gates', 'logs', 'final', 'inputs']) {
    mkdirSync(join(runDir, subdir), { recursive: true });
  }

  writeJsonAtomic(join(runDir, 'inputs', 'manifest.json'), {
    run_id: validatedRunId,
    project_id: validatedProjectId,
    documents: inputs,
    created_at: utcNow(),
  });

  const phases: Record<string, { status: string }> = {};
  for (const phase of dag === 'change' ? CHANGE_PHASES : DEFAULT_PHASES) {
    phases[phase] = { status: 'pending' };
  }

  const run: Record<string, unknown> = {
    run_id: validatedRunId,
    project_id: validatedProjectId,
    task_id: validatedRunId,
    dag,
    state: 'running',
    created_at: utcNow(),
    assurance_scope: validateAssuranceScope(
      options.assuranceScope ?? 'assurance',
    ),
    schema_version: versions['core_schema_version'] ?? '1.0',
    tool_contract_version: versions['tool_contract_version'] ?? '1.0',
    coverage_profile: 'obligation-v1',
    hitl: {
      ...hitl.config,
      source: 'project',
      config_version: 1,
      snapshot_at: utcNow(),
    },
    inputs,
    phases,
    artifacts: [],
    gates: {},
  };
  // 只有显式启用 automation 时才写剖面；off/省略不产生任何 capability_profile，
  // 这样后续 derive/plan 的 ensureAutomationProfile 才能按需启用。
  const automation = options.automation;
  if (automation?.enabled === true) {
    run['capability_profile'] = {
      automation: {
        enabled: true,
        scope: automation.scope ?? 'full',
        scenes: automation.scenes ?? ['common'],
        execution_adapter: automation.executionAdapter ?? 'pytest-local',
        profile_source: 'init-run',
      },
    };
  }
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}

export interface SetAssuranceScopeOptions {
  /**
   * 允许把 assurance 降级为 contract。降级会削弱证据要求，因此必须显式
   * `--force` 并记录一条决策，防止静默自豁免。
   */
  force?: boolean;
  forceReason?: string;
}

function currentAssuranceScope(run: Record<string, unknown>): unknown {
  return run['assurance_scope'];
}

/**
 * 为既有运行设置 `run.json.assurance_scope`。
 *
 * 允许：补写缺失、contract → assurance（收紧）、同值幂等。
 * 禁止：assurance → contract 的静默降级；该方向必须 `force` 并留下决策记录
 * （镜像 automation profile 冻结）。
 */
export function setAssuranceScope(
  runDir: string,
  scope: RunAssuranceScope,
  options: SetAssuranceScopeOptions = {},
): RunAssuranceScope {
  const normalized = validateAssuranceScope(scope);
  const runPath = join(runDir, 'run.json');
  if (!existsSync(runPath)) {
    throw Object.assign(new Error(runPath), { code: 'ENOENT' });
  }

  const isAssuranceToContract = (value: unknown): boolean =>
    value === 'assurance' && normalized === 'contract';

  // 无锁预读只用于决定是否需要决策；真正的写入在 runLock 内重新校验。
  const initial = loadJson(runPath);
  if (isAssuranceToContract(currentAssuranceScope(initial))) {
    if (options.force !== true) {
      throw new ValueError(
        'assurance_scope 不允许从 assurance 静默降级为 contract；' +
          '如确需降级，请使用 --force 并记录决策',
      );
    }
    // askDecision 自己取锁，必须在 runLock 之外调用，避免重入死锁。
    askDecision(runDir, {
      phase: 'automation',
      kind: 'confirm',
      question: '强制把 assurance_scope 从 assurance 降级为 contract',
      context: options.forceReason ?? null,
      allowCustom: true,
      blocking: false,
      dedupeKey: 'assurance-scope-force-downgrade',
      sourceRefs: [{ artifact_type: 'run', path: 'run.json' }],
    });
  }

  return runLock(runDir, () => {
    if (!existsSync(runPath)) {
      throw Object.assign(new Error(runPath), { code: 'ENOENT' });
    }
    const run = loadJson(runPath);
    if (
      isAssuranceToContract(currentAssuranceScope(run)) &&
      options.force !== true
    ) {
      throw new ValueError(
        'assurance_scope 不允许从 assurance 静默降级为 contract；' +
          '如确需降级，请使用 --force 并记录决策',
      );
    }
    run['assurance_scope'] = normalized;
    run['updated_at'] = utcNow();
    writeJsonAtomic(runPath, run);
    return normalized;
  });
}
