/**
 * 增量自动化发布门禁（E-C-G1–E-C-G5）。
 *
 * 本切片只实现 E-C-G1：证明封存基线可复核、变更集存在且与基线 + 新
 * `test-case-ir` 一致、增量计划覆盖新增/变更/移除用例，并且未受影响代码
 * 的当前哈希仍等于基线哈希。后续切片（E-C-G2–E-C-G5）在同一模块扩展。
 *
 * 门禁只读取 run 目录、基线目录与既有工具平面，不执行 Python，也不修改代码。
 */
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildAutomationChangeSet } from './automation_change.js';
import { isDict, loadJson, sha256File, utcNow } from './common.js';

type Dict = Record<string, unknown>;

export type AutomationChangeGate =
  | 'E-C-G1'
  | 'E-C-G2'
  | 'E-C-G3'
  | 'E-C-G4'
  | 'E-C-G5';

export interface AutomationChangeGateOptions {
  runDir: string;
  baselineDir: string;
  /** 默认 `<runDir>/artifacts/automation-change-set.json`。 */
  changeSetPath?: string;
  /** E-C-G3 使用；E-C-G1 忽略。 */
  allowMock?: boolean;
  /** E-C-G3 使用；E-C-G1 忽略。 */
  allowFlaky?: boolean;
}

export interface AutomationChangeGateResult {
  gate: string;
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
}

const ARTIFACTS_DIR = 'artifacts';
const AUTOMATION_BASELINE_MANIFEST = 'automation-baseline-manifest.json';
const LEGACY_BASELINE_MANIFEST = 'manifest.json';
const CHANGE_SET = 'automation-change-set.json';
const INCREMENTAL_PLAN = 'automation-plan-incremental-ir.json';
const RUN_PLAN = 'automation-plan-ir.json';
const RUN_CASES = 'test-case-ir.json';
const RUN_MANIFEST = 'code-manifest.json';
const DEFAULT_CODE_ROOT = join('workspace', 'code');

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function asDictArray(value: unknown): Dict[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Dict =>
          typeof item === 'object' && item !== null && !Array.isArray(item),
      )
    : [];
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

function readJsonIfFile(path: string): Dict | null {
  if (!isFile(path)) return null;
  try {
    return loadJson(path);
  } catch {
    return null;
  }
}

function indexPlanItems(plan: Dict | null): Map<string, Dict> {
  const items = new Map<string, Dict>();
  if (plan === null) return items;
  for (const item of asDictArray(plan['items'])) {
    const caseId = nonEmptyString(item['case_id']);
    if (caseId !== null) items.set(caseId, item);
  }
  return items;
}

function indexCaseIds(caseIr: Dict | null): Set<string> {
  const ids = new Set<string>();
  if (caseIr === null) return ids;
  for (const testCase of asDictArray(caseIr['test_cases'])) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId !== null) ids.add(caseId);
  }
  return ids;
}

/** 复核基线 manifest：`files[]` 中的每个路径必须存在且 sha256 一致。 */
function verifyBaselineManifest(
  baselineDir: string,
  blockers: string[],
  warnings: string[],
): void {
  const automationManifestPath = join(
    baselineDir,
    AUTOMATION_BASELINE_MANIFEST,
  );
  const legacyManifestPath = join(baselineDir, LEGACY_BASELINE_MANIFEST);
  const manifestPath = isFile(automationManifestPath)
    ? automationManifestPath
    : legacyManifestPath;

  if (!isFile(manifestPath)) {
    blockers.push('missing_baseline_manifest');
    return;
  }

  let manifest: Dict;
  try {
    manifest = loadJson(manifestPath);
  } catch {
    blockers.push('invalid_baseline_manifest');
    return;
  }

  const files = asDictArray(manifest['files']);
  if (files.length === 0) {
    // 没有 files[] 时无法证明字节完整性；只保留可见警告供历史基线兼容。
    warnings.push('baseline_manifest_without_files');
    return;
  }

  for (const entry of files) {
    const relative = nonEmptyString(entry['path']);
    if (relative === null) continue;
    const target = join(baselineDir, relative);
    const expected = nonEmptyString(entry['sha256']);
    if (!isFile(target)) {
      blockers.push(`baseline_manifest_missing_file: ${relative}`);
    } else if (expected === null || sha256File(target) !== expected) {
      blockers.push(`baseline_manifest_hash_mismatch: ${relative}`);
    }
  }
}

/**
 * 计算 E-C-G1。结果不落盘；由 CLI 写 `gates/<gate>.json` 并 `recordGate`。
 */
export function checkAutomationChangeGate(
  gate: AutomationChangeGate,
  options: AutomationChangeGateOptions,
): AutomationChangeGateResult {
  const runDir = resolve(options.runDir);
  const baselineDir = resolve(options.baselineDir);

  if (gate !== 'E-C-G1') {
    return {
      gate,
      status: 'fail',
      blockers: [`gate_not_implemented: ${gate}`],
      warnings: [],
      checked_at: utcNow(),
    };
  }

  const blockers: string[] = [];
  const warnings: string[] = [];

  /* 1. 基线 manifest 可复核 ---------------------------------------- */
  verifyBaselineManifest(baselineDir, blockers, warnings);

  /* 2. 变更集：存在则读取，缺失则确定性补建 ------------------------ */
  const changeSetPath =
    options.changeSetPath !== undefined
      ? resolve(runDir, options.changeSetPath)
      : join(runDir, ARTIFACTS_DIR, CHANGE_SET);
  let changeSet: Dict | null = null;
  if (isFile(changeSetPath)) {
    try {
      changeSet = loadJson(changeSetPath);
    } catch {
      blockers.push('invalid_change_set');
    }
  } else {
    try {
      changeSet = buildAutomationChangeSet({ baselineDir, runDir }).changeSet;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      blockers.push(`change_set_build_failed: ${message}`);
    }
  }

  /* 3. 增量计划 ---------------------------------------------------- */
  const incrementalPlanPath = join(
    runDir,
    ARTIFACTS_DIR,
    INCREMENTAL_PLAN,
  );
  let incrementalPlan: Dict | null = null;
  if (!isFile(incrementalPlanPath)) {
    blockers.push('missing_incremental_plan');
  } else {
    try {
      incrementalPlan = loadJson(incrementalPlanPath);
    } catch {
      blockers.push('invalid_incremental_plan');
    }
  }

  /* 4. 变更集与基线/新用例/增量计划的一致性 ------------------------ */
  const runPlan = readJsonIfFile(join(runDir, ARTIFACTS_DIR, RUN_PLAN));
  const runCases = readJsonIfFile(join(runDir, ARTIFACTS_DIR, RUN_CASES));
  const baselinePlan = readJsonIfFile(
    join(baselineDir, ARTIFACTS_DIR, RUN_PLAN),
  );
  const baselineCases = readJsonIfFile(
    join(baselineDir, ARTIFACTS_DIR, RUN_CASES),
  );

  if (changeSet !== null) {
    const cases = isDict(changeSet['cases']) ? changeSet['cases'] : {};
    const added = asStringArray(cases['added']);
    const changed = asStringArray(cases['changed']);
    const removed = asStringArray(cases['removed']);
    const unchanged = asStringArray(cases['unchanged']);

    const runCaseIds = indexCaseIds(runCases);
    const baselineCaseIds = indexCaseIds(baselineCases);
    const runItems = indexPlanItems(runPlan);
    const baselineItems = indexPlanItems(baselinePlan);

    // 变更集必须与当前 test-case-ir 覆盖的用例集合一致。
    for (const caseId of [...added, ...changed]) {
      if (!runCaseIds.has(caseId)) {
        blockers.push(`change_set_inconsistent: ${caseId}`);
      }
    }
    for (const caseId of [...removed, ...unchanged]) {
      if (!baselineCaseIds.has(caseId)) {
        blockers.push(`change_set_inconsistent: ${caseId}`);
      }
    }
    // 当前运行/基线的每个用例都必须被变更集的分组覆盖（防止陈旧变更集）。
    const accountedRun = new Set([...added, ...changed, ...unchanged]);
    for (const caseId of runCaseIds) {
      if (!accountedRun.has(caseId)) {
        blockers.push(`change_set_inconsistent: ${caseId}`);
      }
    }
    const accountedBaseline = new Set([...removed, ...changed, ...unchanged]);
    for (const caseId of baselineCaseIds) {
      if (!accountedBaseline.has(caseId)) {
        blockers.push(`change_set_inconsistent: ${caseId}`);
      }
    }

    // 新增/变更用例必须在运行计划中仍映射到代码目标。
    for (const caseId of [...added, ...changed]) {
      const item = runItems.get(caseId);
      if (item === undefined || nonEmptyString(item['code_artifact']) === null) {
        blockers.push(`missing_code: ${caseId}`);
      }
    }

    if (incrementalPlan !== null) {
      const planItems = indexPlanItems(incrementalPlan);
      const planRemoved = new Set(
        asStringArray(incrementalPlan['removed_code']),
      );

      for (const caseId of [...added, ...changed]) {
        if (!planItems.has(caseId)) {
          blockers.push(`incremental_plan_missing_case: ${caseId}`);
        }
      }
      for (const caseId of removed) {
        const artifact =
          baselineItems.get(caseId) === undefined
            ? null
            : nonEmptyString(baselineItems.get(caseId)?.['code_artifact']);
        if (artifact === null) {
          blockers.push(`incremental_plan_missing_case: ${caseId}`);
        } else if (!planRemoved.has(artifact)) {
          blockers.push(`incremental_plan_missing_case: ${caseId}`);
        }
      }
    }

    // 变更集自带的警告：missing_code / code_changed_without_case_change 阻断，
    // unmapped_artifact 仅告警。
    for (const warning of asStringArray(changeSet['warnings'])) {
      if (
        warning.startsWith('missing_code:') ||
        warning.startsWith('code_changed_without_case_change:')
      ) {
        blockers.push(warning);
      } else {
        warnings.push(warning);
      }
    }

    // summary 必须与明细数组一致。
    const code = isDict(changeSet['code']) ? changeSet['code'] : {};
    const expectedSummary: Record<string, number> = {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      unchanged: unchanged.length,
      affected_code: asStringArray(code['affected']).length,
      removed_code: asStringArray(code['removed']).length,
      unaffected_code: asDictArray(code['unaffected']).length,
    };
    const summary = isDict(changeSet['summary']) ? changeSet['summary'] : null;
    if (summary === null) {
      blockers.push('change_set_summary_missing');
    } else {
      for (const [field, expected] of Object.entries(expectedSummary)) {
        if (summary[field] !== expected) {
          blockers.push(`change_set_summary_mismatch: ${field}`);
        }
      }
    }

    /* 5. 未受影响代码的当前哈希必须等于基线哈希 -------------------- */
    const runManifest = readJsonIfFile(
      join(runDir, ARTIFACTS_DIR, RUN_MANIFEST),
    );
    if (runManifest === null) {
      blockers.push('missing_code_manifest');
    } else {
      const codeRoot = resolve(
        runDir,
        nonEmptyString(runManifest['code_root']) ?? DEFAULT_CODE_ROOT,
      );
      const manifestHashes = new Map<string, string | null>();
      for (const artifact of asDictArray(runManifest['artifacts'])) {
        const path = nonEmptyString(artifact['path']);
        if (path !== null) {
          manifestHashes.set(path, nonEmptyString(artifact['content_hash']));
        }
      }

      for (const entry of asDictArray(code['unaffected'])) {
        const path = nonEmptyString(entry['path']);
        if (path === null) continue;
        const baselineHash = nonEmptyString(entry['baseline_content_hash']);
        const target = join(codeRoot, path);
        // 当前哈希以磁盘文件为准，避免清单未刷新时漏掉代码漂移。
        const currentHash = isFile(target)
          ? sha256File(target)
          : manifestHashes.get(path) ?? null;
        if (
          baselineHash === null ||
          currentHash === null ||
          currentHash !== baselineHash
        ) {
          blockers.push(`unaffected_hash_mismatch: ${path}`);
        }
      }
    }
  }

  const finalBlockers = dedupe(blockers);
  return {
    gate,
    status: finalBlockers.length === 0 ? 'pass' : 'fail',
    blockers: finalBlockers,
    warnings: dedupe(warnings),
    checked_at: utcNow(),
  };
}
