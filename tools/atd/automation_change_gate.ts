/**
 * 增量自动化发布门禁（E-C-G1–E-C-G5）。
 *
 * 本切片实现 E-C-G1–E-C-G5：
 * - E-C-G1：证明封存基线可复核、变更集存在且与基线 + 新 `test-case-ir`
 *   一致、增量计划覆盖新增/变更/移除用例，并且未受影响代码的当前哈希仍
 *   等于基线哈希。
 * - E-C-G2：受影响代码通过 `validateCode`、`preserved[]` 逐字节等于基线
 *   哈希、`removed_code[]` 已删除、受影响文件存在；P0/P1 受影响用例不得
 *   仍是 scaffold stub。
 * - E-C-G3：回归执行结果覆盖增量计划的全部受影响用例（复用 E-G3 的归因、
 *   mock、flake 与 skip 检查，仅把必测集合收窄为 `affected_case_ids`）；
 *   未受影响用例不要求重跑，但必须由基线 manifest 的哈希逐项证明。
 * - E-C-G4：复用 E-G4 评审门禁（结论、findings、输入哈希、静态校验、flake、
 *   覆盖义务），只把 `case_not_passed` 收窄为受影响用例；评审报告
 *   `target_artifacts` 必须覆盖增量计划中的每个受影响代码产物。
 * - E-C-G5：复用 E-G5 共享发布门禁（E-C-G4 pass、评审哈希、执行证据、代码
 *   静态校验、覆盖义务、产物批准、无未决决策），把必测集合与覆盖义务收窄到
 *   受影响用例；并要求 E-C-G1–E-C-G4 的 `input_hash` 与当前输入重算值一致，
 *   用 `stale_gate: <gate>` 拒绝输入已漂移的陈旧门禁链。只允许封存新基线，
 *   不自动发布到目标仓库。
 *
 * 每个 E-C 门禁结果都记录 `input_hash`：对门禁实际消费的变更集、增量计划、
 * 清单、基线与磁盘代码哈希做根级归一化后求 sha256。审批会改写产物的根级
 * status/content_hash，这些信封字段不参与输入哈希，避免通过后的正常审批被
 * 误判为输入漂移。
 *
 * 门禁只读取 run 目录、基线目录与既有工具平面，不执行 Python，也不修改
 * 代码；门禁结果不落盘，由 CLI 写 `gates/<gate>.json` 并 `recordGate`。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildAutomationChangeSet } from './automation_change.js';
import { checkAutomationPublishGate } from './automation_publish_gate.js';
import { checkAutomationReviewGate } from './automation_review.js';
import { isHighRiskCase, isStubSource, validateCode } from './code_validate.js';
import {
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  utcNow,
} from './common.js';
import { checkExecutionGate } from './execution_record.js';
import { safeJoinWithin } from './security.js';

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
  /**
   * 归一化输入（变更集、增量计划、清单、基线、代码哈希等）的 sha256。
   * E-C-G5 重算该值并比对，证明前置门禁链自通过后未发生输入漂移。
   */
  input_hash: string;
}

export interface AutomationChangeGateInputHash {
  /** 当前输入归一化后的 sha256；缺输入时仍给出确定性哈希。 */
  hash: string;
  /** 计算时缺失的输入产物（仅用于诊断，不参与阻断裁决）。 */
  missing: string[];
}

const ARTIFACTS_DIR = 'artifacts';
const AUTOMATION_BASELINE_MANIFEST = 'automation-baseline-manifest.json';
const LEGACY_BASELINE_MANIFEST = 'manifest.json';
const CHANGE_SET = 'automation-change-set.json';
const INCREMENTAL_PLAN = 'automation-plan-incremental-ir.json';
const REVIEW_REPORT = 'automation-review-report.json';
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

interface ChangeSetCases {
  added: string[];
  changed: string[];
  removed: string[];
  unchanged: string[];
}

/** 严格解析字符串数组：非数组、非字符串或空字符串一律判为非法。 */
function parseNonEmptyStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') return null;
    parsed.push(item);
  }
  return parsed;
}

/**
 * 严格解析变更集的 `cases` 分组（与 automation-change-set schema 一致）：
 * 四个字段必须存在且为字符串数组，每个元素必须是非空字符串。
 *
 * 返回 `null` 表示形状非法。调用方必须写 `invalid_change_set`，绝不能像
 * `asStringArray` 那样把缺失/非法值静默收窄成空数组——否则 E-C-G3 的必测
 * 集合与 E-C-G4 的必评审目标会被清空，从而可以用空集绕过执行/评审覆盖。
 */
function parseChangeSetCases(value: unknown): ChangeSetCases | null {
  if (!isDict(value)) return null;
  const added = parseNonEmptyStringList(value['added']);
  const changed = parseNonEmptyStringList(value['changed']);
  const removed = parseNonEmptyStringList(value['removed']);
  const unchanged = parseNonEmptyStringList(value['unchanged']);
  if (
    added === null ||
    changed === null ||
    removed === null ||
    unchanged === null
  ) {
    return null;
  }
  return { added, changed, removed, unchanged };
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

/* ------------------------------------------------------------------ */
/* 门禁输入哈希（增量链新鲜度）                                         */
/* ------------------------------------------------------------------ */

/**
 * 归一化时剔除的根级易变字段：审批会在通过门禁之后改写这些字段，但它们
 * 不构成门禁的语义输入。只剔除根级，嵌套条目（如 manifest.artifacts[]）
 * 的 `content_hash` / `status` 必须保留，否则代码漂移会被抹平。
 */
const VOLATILE_INPUT_FIELDS = new Set([
  'content_hash',
  'status',
  'quality_status',
  'created_at',
  'generated_at',
  'synced_at',
  'built_at',
  'analyzed_at',
  'checked_at',
  'started_at',
  'finished_at',
  'updated_at',
]);

/** 每个 E-C 门禁实际消费的输入键；哈希只覆盖这些键。 */
const GATE_INPUT_KEYS: Record<AutomationChangeGate, readonly string[]> = {
  'E-C-G1': [
    'change_set',
    'incremental_plan',
    'run_plan',
    'run_cases',
    'baseline_manifest',
    'baseline_plan',
    'baseline_cases',
    'unaffected_code_hashes',
    'baseline_code_hashes',
  ],
  'E-C-G2': [
    'incremental_plan',
    'run_cases',
    'run_manifest',
    'code_hashes',
  ],
  'E-C-G3': [
    'change_set',
    'incremental_plan',
    'run_manifest',
    'baseline_manifest',
    'execution_report',
    'code_hashes',
  ],
  'E-C-G4': [
    'change_set',
    'incremental_plan',
    'run_plan',
    'run_cases',
    'run_manifest',
    'baseline_manifest',
    'execution_report',
    'review_report',
    'coverage',
    'code_hashes',
  ],
  // E-C-G5 的哈希只用于记录/审计；封存裁决不依赖它自身。
  'E-C-G5': [
    'change_set',
    'incremental_plan',
    'run_plan',
    'run_cases',
    'run_manifest',
    'baseline_manifest',
    'baseline_plan',
    'baseline_cases',
    'execution_report',
    'review_report',
    'coverage',
    'code_hashes',
    'unaffected_code_hashes',
    'baseline_code_hashes',
  ],
};

function resolveChangeSetPath(
  runDir: string,
  options: AutomationChangeGateOptions,
): string {
  return options.changeSetPath !== undefined
    ? resolve(runDir, options.changeSetPath)
    : join(runDir, ARTIFACTS_DIR, CHANGE_SET);
}

function resolveBaselineManifestPath(baselineDir: string): string {
  const automationManifestPath = join(
    baselineDir,
    AUTOMATION_BASELINE_MANIFEST,
  );
  return isFile(automationManifestPath)
    ? automationManifestPath
    : join(baselineDir, LEGACY_BASELINE_MANIFEST);
}

/**
 * 只保留根级语义字段。时间、哈希与审批状态是易变信封字段，不参与
 * 新鲜度判定；嵌套结构原样保留。
 */
function normalizeGateInputArtifact(value: unknown): unknown {
  if (!isDict(value)) return value ?? null;
  const normalized: Dict = {};
  for (const [key, item] of Object.entries(value)) {
    if (VOLATILE_INPUT_FIELDS.has(key)) continue;
    normalized[key] = item;
  }
  return normalized;
}

/**
 * `code-manifest` 的 `artifacts[].status` 是生命周期派生态：`validate-code`
 * 与执行会在门禁通过后推进它，但代码字节没变。哈希时剔除该字段，避免把
 * 正常状态推进误判为输入漂移；`content_hash` 与路径仍然保留。
 */
function normalizeRunManifest(value: unknown): unknown {
  const normalized = normalizeGateInputArtifact(value);
  if (!isDict(normalized) || !Array.isArray(normalized['artifacts'])) {
    return normalized;
  }
  normalized['artifacts'] = (normalized['artifacts'] as unknown[])
    .filter((entry): entry is Dict => isDict(entry))
    .map((entry) => {
      const copy: Dict = {};
      for (const [key, item] of Object.entries(entry)) {
        if (key === 'status') continue;
        copy[key] = item;
      }
      return copy;
    });
  return normalized;
}

function readNormalizedInput(
  path: string,
  label: string,
  missing: string[],
  normalize: (value: unknown) => unknown = normalizeGateInputArtifact,
): unknown {
  if (!isFile(path)) {
    missing.push(label);
    return null;
  }
  try {
    return normalize(loadJson(path));
  } catch {
    missing.push(`${label}:invalid`);
    return null;
  }
}

function normalizedDict(value: unknown): Dict {
  return isDict(value) ? value : {};
}

/** 从清单/计划/变更集收集本次运行涉及的代码相对路径。 */
function collectRunCodePaths(
  manifest: Dict,
  incrementalPlan: Dict,
  changeSet: Dict,
): string[] {
  const paths = new Set<string>();
  for (const entry of asDictArray(manifest['artifacts'])) {
    const path = nonEmptyString(entry['path']);
    if (path !== null) paths.add(path);
  }
  for (const entry of asDictArray(incrementalPlan['preserved'])) {
    const path = nonEmptyString(entry['code_artifact']);
    if (path !== null) paths.add(path);
  }
  for (const item of asDictArray(incrementalPlan['items'])) {
    const path = nonEmptyString(item['code_artifact']);
    if (path !== null) paths.add(path);
  }
  for (const path of asStringArray(incrementalPlan['removed_code'])) {
    if (path.trim() !== '') paths.add(path);
  }
  const code = normalizedDict(changeSet['code']);
  for (const path of asStringArray(code['affected'])) {
    if (path.trim() !== '') paths.add(path);
  }
  for (const path of asStringArray(code['removed'])) {
    if (path.trim() !== '') paths.add(path);
  }
  for (const entry of asDictArray(code['unaffected'])) {
    const path = nonEmptyString(entry['path']);
    if (path !== null) paths.add(path);
  }
  return [...paths].sort();
}

/** E-C-G1 只用未受影响文件的磁盘哈希证明字节未变。 */
function collectUnaffectedCodePaths(changeSet: Dict): string[] {
  const code = normalizedDict(changeSet['code']);
  const paths = new Set<string>();
  for (const entry of asDictArray(code['unaffected'])) {
    const path = nonEmptyString(entry['path']);
    if (path !== null) paths.add(path);
  }
  return [...paths].sort();
}

function hashCodePaths(rootDir: string, paths: string[]): Dict {
  const hashes: Dict = {};
  for (const path of paths) {
    const target = join(rootDir, path);
    hashes[path] = isFile(target) ? sha256File(target) : null;
  }
  return hashes;
}

/** 基线 manifest.files[] 的磁盘哈希；用于证明封存基线未被改写。 */
function baselineFileHashes(baselineDir: string, manifest: Dict): Dict {
  const hashes: Dict = {};
  for (const entry of asDictArray(manifest['files'])) {
    const path = nonEmptyString(entry['path']);
    if (path === null) continue;
    const target = join(baselineDir, path);
    hashes[path] = isFile(target) ? sha256File(target) : null;
  }
  return hashes;
}

interface GateInputBundle {
  values: Dict;
  missing: string[];
}

/** 一次性读取并归一化全部门禁输入。 */
function buildGateInputBundle(
  options: AutomationChangeGateOptions,
): GateInputBundle {
  const runDir = resolve(options.runDir);
  const baselineDir = resolve(options.baselineDir);
  const missing: string[] = [];

  const changeSet = readNormalizedInput(
    resolveChangeSetPath(runDir, options),
    CHANGE_SET,
    missing,
  );
  const incrementalPlan = readNormalizedInput(
    join(runDir, ARTIFACTS_DIR, INCREMENTAL_PLAN),
    INCREMENTAL_PLAN,
    missing,
  );
  const runManifest = readNormalizedInput(
    join(runDir, ARTIFACTS_DIR, RUN_MANIFEST),
    RUN_MANIFEST,
    missing,
    normalizeRunManifest,
  );
  const baselineManifest = readNormalizedInput(
    resolveBaselineManifestPath(baselineDir),
    AUTOMATION_BASELINE_MANIFEST,
    missing,
  );

  const runCodeRoot = resolve(
    runDir,
    nonEmptyString(normalizedDict(runManifest)['code_root']) ??
      DEFAULT_CODE_ROOT,
  );
  const codePaths = collectRunCodePaths(
    normalizedDict(runManifest),
    normalizedDict(incrementalPlan),
    normalizedDict(changeSet),
  );

  const values: Dict = {
    change_set: changeSet,
    incremental_plan: incrementalPlan,
    run_plan: readNormalizedInput(
      join(runDir, ARTIFACTS_DIR, RUN_PLAN),
      RUN_PLAN,
      missing,
    ),
    run_cases: readNormalizedInput(
      join(runDir, ARTIFACTS_DIR, RUN_CASES),
      RUN_CASES,
      missing,
    ),
    run_manifest: runManifest,
    baseline_manifest: baselineManifest,
    baseline_plan: readNormalizedInput(
      join(baselineDir, ARTIFACTS_DIR, RUN_PLAN),
      `baseline:${RUN_PLAN}`,
      missing,
    ),
    baseline_cases: readNormalizedInput(
      join(baselineDir, ARTIFACTS_DIR, RUN_CASES),
      `baseline:${RUN_CASES}`,
      missing,
    ),
    execution_report: readNormalizedInput(
      join(runDir, ARTIFACTS_DIR, 'execution-report-ir.json'),
      'execution-report-ir.json',
      missing,
    ),
    review_report: readNormalizedInput(
      join(runDir, ARTIFACTS_DIR, REVIEW_REPORT),
      REVIEW_REPORT,
      missing,
    ),
    coverage: readNormalizedInput(
      join(runDir, ARTIFACTS_DIR, 'automation-coverage-ir.json'),
      'automation-coverage-ir.json',
      missing,
    ),
    code_hashes: hashCodePaths(runCodeRoot, codePaths),
    unaffected_code_hashes: hashCodePaths(
      runCodeRoot,
      collectUnaffectedCodePaths(normalizedDict(changeSet)),
    ),
    baseline_code_hashes: baselineFileHashes(
      baselineDir,
      normalizedDict(baselineManifest),
    ),
  };

  return { values, missing };
}

function hashGateInputs(
  gate: AutomationChangeGate,
  values: Dict,
): string {
  const selected: Dict = {};
  for (const key of GATE_INPUT_KEYS[gate]) {
    selected[key] = values[key] ?? null;
  }
  return sha256Text(canonicalJson(selected));
}

/** 某门禁当前输入的期望哈希；供 CLI 写入与 E-C-G5 复核共用。 */
export function automationChangeGateInputHash(
  gate: AutomationChangeGate,
  options: AutomationChangeGateOptions,
): AutomationChangeGateInputHash {
  const bundle = buildGateInputBundle(options);
  return {
    hash: hashGateInputs(gate, bundle.values),
    missing: bundle.missing,
  };
}

function computeGateInputHashes(
  gates: readonly AutomationChangeGate[],
  options: AutomationChangeGateOptions,
): Map<AutomationChangeGate, string> {
  const bundle = buildGateInputBundle(options);
  const hashes = new Map<AutomationChangeGate, string>();
  for (const gate of gates) {
    hashes.set(gate, hashGateInputs(gate, bundle.values));
  }
  return hashes;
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
): void {
  const manifestPath = resolveBaselineManifestPath(baselineDir);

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
    // 空 files[] 不能证明任何字节完整性；没有历史基线豁免，直接阻断。
    blockers.push('baseline_manifest_unverifiable');
    return;
  }

  for (const entry of files) {
    const relative = nonEmptyString(entry['path']);
    if (relative === null) continue;
    let target: string;
    try {
      target = safeJoinWithin(baselineDir, relative);
    } catch {
      blockers.push(`baseline_manifest_path_invalid: ${relative}`);
      continue;
    }
    const expected = nonEmptyString(entry['sha256']);
    if (!isFile(target)) {
      blockers.push(`baseline_manifest_missing_file: ${relative}`);
    } else if (expected === null || sha256File(target) !== expected) {
      blockers.push(`baseline_manifest_hash_mismatch: ${relative}`);
    }
  }
}

/**
 * 计算 E-C-G2：增量 scaffold / validate 之后的代码门禁。
 *
 * 不信任增量计划自报的通过状态，而是以磁盘现值重新取证：
 * - 复用 `validateCode` 的全量静态校验（危险调用、空测试、恒真断言等）；
 * - `preserved[]` 的磁盘 sha256 必须等于计划记录的 `content_hash`；
 * - `removed_code[]` 不得仍存在于磁盘；
 * - `items[].code_artifact` 必须存在；P0/P1 用例不得仍是 scaffold stub。
 */
function checkIncrementalCodeGate(
  runDir: string,
  blockers: string[],
  warnings: string[],
): void {
  /* 1. 全量静态校验：任何 blocker 都上抛 -------------------------- */
  // 门禁只读：状态推进只由显式 validate-code 命令完成。
  const validation = validateCode({ runDir, updateStatus: false });
  for (const blocker of validation.blockers) {
    blockers.push(`code_validation: ${blocker}`);
  }
  for (const warning of validation.warnings) {
    warnings.push(warning);
  }

  /* 2. 增量计划 ---------------------------------------------------- */
  const incrementalPlanPath = join(runDir, ARTIFACTS_DIR, INCREMENTAL_PLAN);
  if (!isFile(incrementalPlanPath)) {
    blockers.push('missing_incremental_plan');
    return;
  }
  let plan: Dict;
  try {
    plan = loadJson(incrementalPlanPath);
  } catch {
    blockers.push('invalid_incremental_plan');
    return;
  }

  const codeRoot = resolve(
    runDir,
    nonEmptyString(plan['code_root']) ?? DEFAULT_CODE_ROOT,
  );

  /* 3. preserved：必须逐字节等于基线哈希 --------------------------- */
  for (const entry of asDictArray(plan['preserved'])) {
    const artifact = nonEmptyString(entry['code_artifact']);
    if (artifact === null) continue;
    const expected = nonEmptyString(entry['content_hash']);
    const target = join(codeRoot, artifact);
    // 文件缺失同样视为哈希不符：preserved 证明的是字节一致，不是“没改”。
    const actual = isFile(target) ? sha256File(target) : null;
    if (expected === null || actual === null || actual !== expected) {
      blockers.push(`preserved_hash_mismatch: ${artifact}`);
    }
  }

  /* 4. removed_code：不得仍存在 ------------------------------------ */
  for (const artifact of asStringArray(plan['removed_code'])) {
    if (artifact.trim() === '') continue;
    if (existsSync(join(codeRoot, artifact))) {
      blockers.push(`removed_code_present: ${artifact}`);
    }
  }

  /* 5. 受影响文件必须存在；P0/P1 stub 阻断 ------------------------ */
  // 高风险判定复用 E-G2 口径：P0/P1 或 HIGH/CRITICAL；P3 stub 允许通过。
  const caseIr = readJsonIfFile(join(runDir, ARTIFACTS_DIR, RUN_CASES));
  const highRiskCases = new Set<string>();
  for (const testCase of asDictArray(caseIr?.['test_cases'])) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId !== null && isHighRiskCase(testCase)) {
      highRiskCases.add(caseId);
    }
  }

  for (const item of asDictArray(plan['items'])) {
    const artifact = nonEmptyString(item['code_artifact']);
    if (artifact === null) continue;
    const target = join(codeRoot, artifact);
    if (!isFile(target)) {
      blockers.push(`missing_affected_code: ${artifact}`);
      continue;
    }
    const caseId = nonEmptyString(item['case_id']);
    if (caseId === null || !highRiskCases.has(caseId)) continue;
    let source: string;
    try {
      source = readFileSync(target, 'utf8');
    } catch {
      blockers.push(`unreadable_affected_code: ${artifact}`);
      continue;
    }
    if (isStubSource(source)) {
      blockers.push(`high_risk_stub: ${caseId}`);
    }
  }
}

/**
 * 读取变更集：优先磁盘产物，缺失时与 E-C-G1 一样确定性补建。
 * 返回 `null` 时已写入具体 blocker，调用方直接跳过后续比较。
 *
 * 这里统一做形状校验：`cases.{added,changed,removed,unchanged}` 非法时返回
 * `null` 并写 `invalid_change_set`，保证所有消费变更集的门禁（E-C-G1、
 * E-C-G3、E-C-G4、E-C-G5）都不会把 malformed 变更集当成空集放行。
 */
function loadChangeSet(
  runDir: string,
  baselineDir: string,
  options: AutomationChangeGateOptions,
  blockers: string[],
): Dict | null {
  const changeSetPath = resolveChangeSetPath(runDir, options);
  let changeSet: Dict;
  if (isFile(changeSetPath)) {
    try {
      changeSet = loadJson(changeSetPath);
    } catch {
      blockers.push('invalid_change_set');
      return null;
    }
  } else {
    try {
      changeSet = buildAutomationChangeSet({ baselineDir, runDir }).changeSet;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      blockers.push(`change_set_build_failed: ${message}`);
      return null;
    }
  }
  if (parseChangeSetCases(changeSet['cases']) === null) {
    blockers.push('invalid_change_set');
    return null;
  }
  return changeSet;
}

interface BaselineCodeProof {
  /** 封存时实际文件字节的 sha256，未受影响证明的权威来源。 */
  sha256: string | null;
  /** 基线代码清单声明的 content_hash（通常等于 sha256）。 */
  contentHash: string | null;
}

/**
 * 从封存基线 manifest 建立 `代码相对路径 -> 哈希证明`。
 * 优先使用 `code_files[]`（路径相对 code root）；旧格式只有 `files[]`
 * （路径相对基线根目录，如 `workspace/code/...`）时按前缀还原。
 */
function loadBaselineCodeProofs(
  baselineDir: string,
  blockers: string[],
): Map<string, BaselineCodeProof> | null {
  const manifestPath = resolveBaselineManifestPath(baselineDir);
  if (!isFile(manifestPath)) {
    blockers.push('missing_baseline_manifest');
    return null;
  }

  let manifest: Dict;
  try {
    manifest = loadJson(manifestPath);
  } catch {
    blockers.push('invalid_baseline_manifest');
    return null;
  }

  const proofs = new Map<string, BaselineCodeProof>();
  const baselineCodeRoot = join(baselineDir, DEFAULT_CODE_ROOT);
  for (const entry of asDictArray(manifest['code_files'])) {
    const path = nonEmptyString(entry['path']);
    if (path === null) continue;
    try {
      safeJoinWithin(baselineCodeRoot, path);
    } catch {
      blockers.push(`baseline_manifest_path_invalid: ${path}`);
      continue;
    }
    proofs.set(path, {
      sha256: nonEmptyString(entry['sha256']),
      contentHash: nonEmptyString(entry['content_hash']),
    });
  }

  if (proofs.size === 0) {
    const prefix = 'workspace/code/';
    for (const entry of asDictArray(manifest['files'])) {
      const raw = nonEmptyString(entry['path']);
      if (raw === null || !raw.startsWith(prefix)) continue;
      try {
        safeJoinWithin(baselineDir, raw);
      } catch {
        blockers.push(`baseline_manifest_path_invalid: ${raw}`);
        continue;
      }
      proofs.set(raw.slice(prefix.length), {
        sha256: nonEmptyString(entry['sha256']),
        contentHash: null,
      });
    }
  }
  return proofs;
}

/**
 * E-C-G3 的 mock 放行由 `run.json.assurance_scope` 权威裁决，与 E-C-G5 同口径：
 * 只有显式 `contract` 才允许 mock；`assurance`、缺失或非法值一律阻断。
 * 调用方传入的 allowMock 不得把 assurance 运行放宽（防止 --allow-mock 绕过）。
 */
function resolveAllowMock(runDir: string, requested: boolean): boolean {
  const run = readJsonIfFile(join(runDir, 'run.json'));
  return run !== null && run['assurance_scope'] === 'contract'
    ? requested
    : false;
}

interface IncrementalCases {
  plan: Dict | null;
  changeSet: Dict | null;
  /** 必须重跑 / 重评审的用例集合（变更集 added ∪ changed）。 */
  affectedCaseIds: string[];
}

/**
 * 读取增量计划与变更集，并推导受影响用例集合。
 *
 * 必测集合不信任增量计划自报的 `affected_case_ids`：它缺失、被清空或含
 * 多余条目都不得收窄集合。变更集不可用时门禁已阻断，退回计划自报集合仅
 * 用于让后续检查仍然生效。E-C-G3（执行）与 E-C-G4（评审）共用本函数，
 * 保证两处对“受影响”的口径一致。
 */
function resolveIncrementalCases(
  runDir: string,
  baselineDir: string,
  options: AutomationChangeGateOptions,
  blockers: string[],
): IncrementalCases {
  const incrementalPlanPath = join(runDir, ARTIFACTS_DIR, INCREMENTAL_PLAN);
  let plan: Dict | null = null;
  if (!isFile(incrementalPlanPath)) {
    blockers.push('missing_incremental_plan');
  } else {
    try {
      plan = loadJson(incrementalPlanPath);
    } catch {
      blockers.push('invalid_incremental_plan');
    }
  }

  const changeSet = loadChangeSet(runDir, baselineDir, options, blockers);

  // `affected_case_ids` 若存在必须是数组；非数组即视为计划非法。
  let planAffectedCaseIds: string[] | null = null;
  if (plan !== null) {
    const declared = plan['affected_case_ids'];
    if (declared === undefined) {
      planAffectedCaseIds = [];
    } else if (Array.isArray(declared)) {
      planAffectedCaseIds = asStringArray(declared);
    } else {
      blockers.push('invalid_incremental_plan');
    }
  }

  let affectedCaseIds: string[];
  if (changeSet !== null) {
    // loadChangeSet 已保证 cases 形状合法；这里仍显式解析而不用会被静默
    // 过滤的 asStringArray，确保必测集合只来自合法的 added ∪ changed。
    const cases = parseChangeSetCases(changeSet['cases']);
    if (cases === null) {
      blockers.push('invalid_change_set');
      affectedCaseIds = planAffectedCaseIds ?? [];
    } else {
      affectedCaseIds = dedupe([...cases.added, ...cases.changed]);
    }
  } else {
    // 变更集非法/不可用时 loadChangeSet 已写 blocker，这里退回计划自报
    // 集合仅用于让后续检查仍然生效；门禁不会因此变成 pass。
    affectedCaseIds = planAffectedCaseIds ?? [];
  }

  // 增量计划必须覆盖必测集合；遗漏逐项显式阻断。
  if (planAffectedCaseIds !== null) {
    const declaredSet = new Set(planAffectedCaseIds);
    for (const caseId of affectedCaseIds) {
      if (!declaredSet.has(caseId)) {
        blockers.push(`incremental_plan_missing_affected_case: ${caseId}`);
      }
    }
  }

  return { plan, changeSet, affectedCaseIds };
}

/**
 * 计算 E-C-G3：回归执行门禁。
 *
 * - 受影响用例必须全部有执行结果；直接复用 E-G3 的归因、mock、flake 与
 *   skip 检查，只通过 `requiredCaseIds` 收窄必测集合。
 * - 未受影响用例不要求重跑；其证明来自基线 manifest 的哈希，而不是本次
 *   执行报告。变更集自报清单之外，再从基线/运行清单独立推导实际未受影响
 *   路径，防止删除变更集条目绕过证明。
 */
function checkIncrementalExecutionGate(
  runDir: string,
  baselineDir: string,
  options: AutomationChangeGateOptions,
  blockers: string[],
  warnings: string[],
): void {
  /* 1–2. 增量计划、变更集与必测集合 ---------------------------- */
  const { changeSet, affectedCaseIds: requiredCaseIds } = resolveIncrementalCases(
    runDir,
    baselineDir,
    options,
    blockers,
  );

  /* 3. 执行门禁：只要求必测用例有结果 --------------------------- */
  // 注意：必测集合收窄，但 blocked/未归因失败/无理由 skip 等质量检查
  // 仍覆盖报告中出现的全部结果，不因“未受影响”而放行。
  const execution = checkExecutionGate(runDir, {
    allowMock: resolveAllowMock(runDir, options.allowMock === true),
    allowFlaky: options.allowFlaky === true,
    requiredCaseIds,
  });
  for (const blocker of execution.blockers) blockers.push(blocker);
  for (const warning of execution.warnings) warnings.push(warning);

  /* 4. 未受影响代码：baseline manifest 哈希证明 ----------------- */
  if (changeSet === null) return;

  const proofs = loadBaselineCodeProofs(baselineDir, blockers);
  if (proofs === null) return;

  const code = isDict(changeSet['code']) ? changeSet['code'] : {};
  const unaffected = asDictArray(code['unaffected']);
  const affectedPaths = new Set(asStringArray(code['affected']));
  const removedPaths = new Set(asStringArray(code['removed']));

  // 4a. 变更集自报的每个未受影响项都必须能在基线 manifest 中逐项对上。
  const provenPaths = new Set<string>();
  for (const entry of unaffected) {
    const path = nonEmptyString(entry['path']);
    if (path === null) continue;
    provenPaths.add(path);
    const declared = nonEmptyString(entry['baseline_content_hash']);
    const proof = proofs.get(path);
    const expected =
      proof === undefined ? null : (proof.sha256 ?? proof.contentHash);
    if (declared === null || expected === null || declared !== expected) {
      blockers.push(`unaffected_proof_missing: ${path}`);
    }
  }

  // 4b. 从基线/运行清单独立推导实际未受影响路径：字节一致且不属于
  // affected / removed。变更集若删掉条目，仍会被这里补回并阻断。
  const runManifest = readJsonIfFile(
    join(runDir, ARTIFACTS_DIR, RUN_MANIFEST),
  );
  if (runManifest === null) {
    blockers.push('missing_code_manifest');
    return;
  }
  const runHashes = new Map<string, string | null>();
  for (const entry of asDictArray(runManifest['artifacts'])) {
    const path = nonEmptyString(entry['path']);
    if (path !== null) {
      runHashes.set(path, nonEmptyString(entry['content_hash']));
    }
  }

  for (const [path, proof] of proofs) {
    if (affectedPaths.has(path) || removedPaths.has(path)) continue;
    const baselineHash = proof.sha256 ?? proof.contentHash;
    const runHash = runHashes.get(path);
    if (
      baselineHash === null ||
      runHash === undefined ||
      runHash !== baselineHash
    ) {
      // 已变更、已移除或无法证明字节一致：不属于“未受影响”，由
      // E-C-G1/E-C-G2 负责；这里不得把未受影响算作已重跑。
      continue;
    }
    if (!provenPaths.has(path)) {
      blockers.push(`unaffected_proof_missing: ${path}`);
    }
  }
}

/**
 * 计算 E-C-G4：回归评审门禁。
 *
 * 复用 E-G4 评审门禁的全部机器可验证证据（结论、findings、输入哈希、静态
 * 校验、flake、覆盖义务），只通过 `requiredCaseIds` 把 `case_not_passed`
 * 收窄到受影响用例：未受影响用例由基线哈希证明，不要求重新评审通过。
 * 另外要求评审报告 `target_artifacts` 覆盖每个受影响用例解析出的
 * `code_artifact` 与变更集自报的受影响代码，否则视为未评审。
 */
function checkIncrementalReviewGate(
  runDir: string,
  baselineDir: string,
  options: AutomationChangeGateOptions,
  blockers: string[],
  warnings: string[],
): void {
  const { plan, changeSet, affectedCaseIds } = resolveIncrementalCases(
    runDir,
    baselineDir,
    options,
    blockers,
  );

  /* 1. 评审门禁：只要求受影响用例有 passed 结果 ------------------ */
  const review = checkAutomationReviewGate(runDir, {
    requiredCaseIds: affectedCaseIds,
  });
  for (const blocker of review.blockers) blockers.push(blocker);
  for (const warning of review.warnings) warnings.push(warning);

  /* 2. 评审覆盖清单必须包含每个受影响代码产物 ------------------- */
  if (plan === null) return;

  // 每个受影响用例都必须解析到非空 `code_artifact`；计划项缺失、case_id
  // 未映射或产物被清空时都显式阻断，不能静默跳过（否则评审可漏文件）。
  const planItemsByCase = new Map<string, Dict>();
  for (const item of asDictArray(plan['items'])) {
    const caseId = nonEmptyString(item['case_id']);
    if (caseId !== null) planItemsByCase.set(caseId, item);
  }

  const requiredArtifacts = new Set<string>();
  for (const caseId of affectedCaseIds) {
    const artifact = nonEmptyString(
      planItemsByCase.get(caseId)?.['code_artifact'],
    );
    if (artifact === null) {
      blockers.push(`missing_affected_code: ${caseId}`);
    } else {
      requiredArtifacts.add(artifact);
    }
  }

  // 变更集自报的受影响代码同样必须在评审覆盖清单中；即便增量计划把某个
  // 文件挪到未受影响用例或清空计划项，也无法绕过这一交叉校验。
  const code = changeSet !== null && isDict(changeSet['code'])
    ? changeSet['code']
    : {};
  for (const path of asStringArray(code['affected'])) {
    if (path.trim() !== '') requiredArtifacts.add(path);
  }

  const report = readJsonIfFile(join(runDir, ARTIFACTS_DIR, REVIEW_REPORT));
  // 报告缺失或不可解析时评审门禁已阻断，这里不再重复报缺失。
  if (report === null) return;

  const targets = new Set(asStringArray(report['target_artifacts']));
  for (const artifact of requiredArtifacts) {
    if (!targets.has(artifact)) {
      blockers.push(`review_target_missing: ${artifact}`);
    }
  }
}

/**
 * 计算 E-C-G5：增量封存门禁。
 *
 * E-C-G5 是 E-G5 的增量变体：复用共享发布门禁的评审、执行、代码与产物
 * 检查，但把必测集合收窄为变更集推导出的受影响用例（added ∪ changed），
 * 覆盖义务也只重新核实与受影响用例关联的 HIGH/CRITICAL 义务；未受影响
 * 义务沿用已封存基线的状态。封存前还要求完整的增量门禁链 E-C-G1–E-C-G4
 * 全部为 pass，并把变更集声明的基线与本次评估基线绑定。门禁只到「允许
 * 封存」，绝不发布到目标仓库——发布仍是显式 `publish-automation-code`。
 */
function checkIncrementalSealGate(
  runDir: string,
  baselineDir: string,
  options: AutomationChangeGateOptions,
  blockers: string[],
  warnings: string[],
): void {
  /* 1. 增量门禁链 E-C-G1–E-C-G4 必须全部产出 pass 结果（fail closed） */
  // 门禁产物才是权威凭据；run.json.gates 里残留的旧登记不能替代它。
  // 这一步把变更集一致性、代码哈希证明与执行覆盖绑定到封存决策上。
  const chainGates = [
    'E-C-G1',
    'E-C-G2',
    'E-C-G3',
    'E-C-G4',
  ] as const;
  const chainResults = new Map<string, Dict | null>();
  for (const requiredGate of chainGates) {
    const gatePath = join(runDir, 'gates', `${requiredGate}.json`);
    if (!isFile(gatePath)) {
      blockers.push(`missing_gate: ${requiredGate}`);
      continue;
    }
    const gateResult = readJsonIfFile(gatePath);
    if (gateResult === null) {
      blockers.push(`invalid_gate: ${requiredGate}`);
      continue;
    }
    chainResults.set(requiredGate, gateResult);
    if (gateResult['status'] !== 'pass') {
      blockers.push(`gate_not_pass: ${requiredGate}`);
    }
  }

  /* 2. 必测集合与变更集：added ∪ changed（不信任计划自报清单） ---- */
  // 先解析变更集：缺失时门禁会确定性补建，补建结果随后也进入输入哈希。
  const { changeSet, affectedCaseIds } = resolveIncrementalCases(
    runDir,
    baselineDir,
    options,
    blockers,
  );

  /* 2b. 门禁链新鲜度：重算前置门禁的输入哈希 --------------------- */
  // 只有 pass 状态不够：基线、变更集、清单或代码在门禁通过后漂移时，
  // 旧门禁结果必须作废，不允许陈旧 pass 封存一个已漂移的基线。
  const expectedHashes = computeGateInputHashes(chainGates, options);
  for (const requiredGate of chainGates) {
    const gateResult = chainResults.get(requiredGate);
    if (gateResult === undefined || gateResult === null) continue;
    const declared = gateResult['input_hash'];
    if (
      typeof declared !== 'string' ||
      declared.trim() === '' ||
      declared !== expectedHashes.get(requiredGate)
    ) {
      blockers.push(`stale_gate: ${requiredGate}`);
    }
  }

  /* 3. 变更集声明的基线必须就是本次评估的基线 -------------------- */
  // 否则封存会写入一个从未被 E-C-G1/E-C-G3 证明过的 parent_baseline_id。
  if (changeSet !== null) {
    const declaredBaseline = changeSet['baseline_dir'];
    if (typeof declaredBaseline === 'string' && declaredBaseline.trim() !== '') {
      const declaredResolved = resolve(declaredBaseline);
      if (declaredResolved !== baselineDir) {
        blockers.push(
          `change_set_baseline_mismatch: ${declaredResolved} != ${baselineDir}`,
        );
      }
    }
  }

  /* 4. 复用共享发布门禁，收窄到受影响用例 ------------------------ */
  const publish = checkAutomationPublishGate({
    runDir,
    gate: 'E-C-G5',
    baselineDir,
    requiredCaseIds: affectedCaseIds,
  });
  for (const blocker of publish.blockers) blockers.push(blocker);
  for (const warning of publish.warnings) warnings.push(warning);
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

  // 在门禁检查之后计算输入哈希：E-C-G1/G3 可能会确定性补建缺失的变更集。
  const buildResult = (
    gateName: AutomationChangeGate,
    collectedBlockers: string[],
    collectedWarnings: string[],
  ): AutomationChangeGateResult => {
    const finalBlockers = dedupe(collectedBlockers);
    return {
      gate: gateName,
      status: finalBlockers.length === 0 ? 'pass' : 'fail',
      blockers: finalBlockers,
      warnings: dedupe(collectedWarnings),
      checked_at: utcNow(),
      input_hash: automationChangeGateInputHash(gateName, options).hash,
    };
  };

  if (gate === 'E-C-G2') {
    const blockers: string[] = [];
    const warnings: string[] = [];
    checkIncrementalCodeGate(runDir, blockers, warnings);
    return buildResult(gate, blockers, warnings);
  }

  if (gate === 'E-C-G3') {
    const blockers: string[] = [];
    const warnings: string[] = [];
    checkIncrementalExecutionGate(
      runDir,
      baselineDir,
      options,
      blockers,
      warnings,
    );
    return buildResult(gate, blockers, warnings);
  }

  if (gate === 'E-C-G4') {
    const blockers: string[] = [];
    const warnings: string[] = [];
    checkIncrementalReviewGate(
      runDir,
      baselineDir,
      options,
      blockers,
      warnings,
    );
    return buildResult(gate, blockers, warnings);
  }

  if (gate === 'E-C-G5') {
    const blockers: string[] = [];
    const warnings: string[] = [];
    checkIncrementalSealGate(
      runDir,
      baselineDir,
      options,
      blockers,
      warnings,
    );
    return buildResult(gate, blockers, warnings);
  }

  if (gate !== 'E-C-G1') {
    const blockers = [`gate_not_implemented: ${gate}`];
    return buildResult(gate, blockers, []);
  }

  const blockers: string[] = [];
  const warnings: string[] = [];

  /* 1. 基线 manifest 可复核 ---------------------------------------- */
  verifyBaselineManifest(baselineDir, blockers);

  /* 2. 变更集：存在则读取，缺失则确定性补建 ------------------------ */
  const changeSet = loadChangeSet(runDir, baselineDir, options, blockers);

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
      for (const entry of asDictArray(code['unaffected'])) {
        const path = nonEmptyString(entry['path']);
        if (path === null) continue;
        const baselineHash = nonEmptyString(entry['baseline_content_hash']);
        const target = join(codeRoot, path);
        // 未受影响路径来自运行清单/计划，文件必须存在；不再回退清单声明哈希，
        // 否则删除文件后仍会读到 sync 之前的旧哈希而误判为通过。
        const currentHash = isFile(target) ? sha256File(target) : null;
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

  return buildResult(gate, blockers, warnings);
}
