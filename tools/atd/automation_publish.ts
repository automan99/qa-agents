/** E12 自动化代码发布与 E-G5 发布门禁。
 *
 * 生成、校验、执行都发生在 run 目录下的受控 staging workspace，目标仓库在
 * E-G5 通过前保持不变。`publishAutomationCode` 按 `code-manifest.json` 把
 * 代码复制到目标仓库：默认 dry-run，只计算并落盘发布记录；加 `apply` 后才
 * 真正写入。任何哈希不匹配或目标冲突都拒绝发布。
 *
 * `checkAutomationPublishGate` 只读取 run 目录内的产物与目标文件哈希，
 * 不执行 Python，也不写 `gates/E-G5.json`（由调用方负责落盘）。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import {
  ValueError,
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import { allowedRoots, isWithin } from './security.js';

type Dict = Record<string, unknown>;

export interface PublishAutomationCodeOptions {
  runDir: string;
  /** 目标仓库根目录。未提供时使用 automation-plan-ir 的 target_root。 */
  targetRoot?: string;
  /** 默认 false：计算发布记录，不写目标文件。 */
  apply?: boolean;
}

export interface PublishAutomationCodeResult {
  recordPath: string;
  record: Record<string, unknown>;
  applied: boolean;
  copied: number;
  skipped: number;
  conflicts: number;
}

export interface AutomationPublishGateResult {
  gate: 'E-G5';
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
}

const ARTIFACTS_DIR = 'artifacts';
const MANIFEST = 'code-manifest.json';
const PLAN = 'automation-plan-ir.json';
const REVIEW = 'automation-review-report.json';
const EXECUTION = 'execution-report-ir.json';
const COVERAGE = 'automation-coverage-ir.json';
const RECORD = 'publish-record-ir.json';
const DEFAULT_CODE_ROOT = join('workspace', 'code');

const HIGH_RISK = new Set(['HIGH', 'CRITICAL']);
const WAIVING_DISPOSITIONS = new Set(['not_applicable', 'waived']);
const APPLIED_FILE_STATUSES = new Set(['copied', 'skipped']);
const STAGE_GATE_FAMILIES = [
  ['E-G1', 'E-G2', 'E-G3', 'E-G4'],
  ['E-C-G1', 'E-C-G2', 'E-C-G3', 'E-C-G4'],
];

type PublishFileStatus = 'would_copy' | 'copied' | 'skipped' | 'conflict';

interface PlannedFile {
  path: string;
  sourcePath: string;
  targetPath: string;
  sourceHash: string;
  targetHash: string | null;
  status: PublishFileStatus;
}

interface ArtifactState {
  present: boolean;
  valid: boolean;
  data: Dict | null;
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function artifactPath(runDir: string, name: string): string {
  return join(runDir, ARTIFACTS_DIR, name);
}

function readArtifact(runDir: string, name: string): ArtifactState {
  const path = artifactPath(runDir, name);
  if (!isFile(path)) return { present: false, valid: false, data: null };
  try {
    return { present: true, valid: true, data: loadJson(path) };
  } catch {
    return { present: true, valid: false, data: null };
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    const text = nonEmptyString(value);
    if (text !== null) return text;
  }
  return null;
}

/** 记录中的目标哈希优先使用产物声明的 `content_hash`，缺失时回退到文件哈希。 */
function artifactRef(runDir: string, name: string, artifactType: string): Dict | null {
  const path = artifactPath(runDir, name);
  if (!isFile(path)) return null;
  let contentHash = sha256File(path);
  try {
    const declared = nonEmptyString(loadJson(path)['content_hash']);
    if (declared !== null) contentHash = declared;
  } catch {
    /* 保留文件哈希 */
  }
  return {
    artifact_type: artifactType,
    path: `${ARTIFACTS_DIR}/${name}`,
    content_hash: contentHash,
  };
}

function stripTimestamps(record: Dict): Dict {
  const result: Dict = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'content_hash' || key === 'created_at' || key.endsWith('_at')) continue;
    result[key] = value;
  }
  return result;
}

function resolveCodeRoot(runDir: string, manifest: Dict, plan: Dict | null): string {
  const configured =
    firstString(manifest['code_root'], plan?.['code_root']) ?? DEFAULT_CODE_ROOT;
  const codeRoot = resolve(runDir, configured);
  if (!isWithin(runDir, codeRoot)) {
    throw new ValueError(`codeRoot 必须位于 runDir 内：${codeRoot}`);
  }
  return codeRoot;
}

function resolveTargetRoot(
  runDir: string,
  options: PublishAutomationCodeOptions,
  plan: Dict | null,
  codeRoot: string,
): string {
  const explicit = nonEmptyString(options.targetRoot);
  let targetRoot: string;
  if (explicit !== null) {
    targetRoot = resolve(explicit);
  } else {
    const planned = nonEmptyString(plan?.['target_root']);
    if (planned === null) {
      throw new ValueError('缺少目标仓库根目录：请提供 targetRoot 或 automation-plan-ir.target_root');
    }
    targetRoot = resolve(runDir, planned);
  }

  if (isWithin(codeRoot, targetRoot)) {
    throw new ValueError(`targetRoot 不能等于或位于 codeRoot 内：${targetRoot}`);
  }

  const roots = allowedRoots();
  if (roots.length > 0 && !roots.some((root) => isWithin(root, targetRoot))) {
    throw new ValueError(
      `targetRoot 不在允许的根目录内：${targetRoot}（允许：${roots.join(', ')}）`,
    );
  }
  return targetRoot;
}

function copyAtomic(sourcePath: string, targetPath: string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const temporary = join(dirname(targetPath), `.${basename(targetPath)}.${suffix}.tmp`);
  try {
    copyFileSync(sourcePath, temporary);
    renameSync(temporary, targetPath);
  } finally {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* 忽略清理失败 */
    }
  }
}

function planFiles(
  runDir: string,
  manifest: Dict,
  codeRoot: string,
  targetRoot: string,
): PlannedFile[] {
  const rawArtifacts = manifest['artifacts'];
  if (!Array.isArray(rawArtifacts)) {
    throw new ValueError(`代码清单缺少 artifacts 数组：${artifactPath(runDir, MANIFEST)}`);
  }

  const planned: PlannedFile[] = [];
  for (let index = 0; index < rawArtifacts.length; index += 1) {
    const entry = rawArtifacts[index];
    if (!isDict(entry)) {
      throw new ValueError(`无效的代码清单条目：${index}`);
    }
    const relativePath = entry['path'];
    if (typeof relativePath !== 'string' || relativePath.trim() === '') {
      throw new ValueError(`无效的代码资产路径：${index}`);
    }
    const declaredHash = entry['content_hash'];
    if (typeof declaredHash !== 'string' || declaredHash.trim() === '') {
      throw new ValueError(`代码资产缺少 content_hash：${relativePath}`);
    }

    const sourcePath = resolve(codeRoot, relativePath);
    if (!isWithin(codeRoot, sourcePath) || sourcePath === resolve(codeRoot)) {
      throw new ValueError(`源文件必须位于 codeRoot 内：${relativePath}`);
    }
    if (!isFile(sourcePath)) {
      throw new ValueError(`缺少源文件：${relativePath}`);
    }
    const sourceHash = sha256File(sourcePath);
    if (sourceHash !== declaredHash) {
      throw new ValueError(
        `源文件哈希不匹配：${relativePath}（清单 ${declaredHash}，实际 ${sourceHash}）`,
      );
    }

    const targetPath = resolve(targetRoot, relativePath);
    if (!isWithin(targetRoot, targetPath) || targetPath === resolve(targetRoot)) {
      throw new ValueError(`目标文件必须位于 targetRoot 内：${relativePath}`);
    }
    if (existsSync(targetPath) && !isFile(targetPath)) {
      throw new ValueError(`目标路径不是文件：${relativePath}`);
    }
    if (!isFile(targetPath)) {
      planned.push({
        path: relativePath,
        sourcePath,
        targetPath,
        sourceHash,
        targetHash: null,
        status: 'would_copy',
      });
      continue;
    }
    const targetHash = sha256File(targetPath);
    planned.push({
      path: relativePath,
      sourcePath,
      targetPath,
      sourceHash,
      targetHash,
      status: targetHash === sourceHash ? 'skipped' : 'conflict',
    });
  }
  return planned;
}

function countStatuses(planned: PlannedFile[]): {
  copied: number;
  skipped: number;
  wouldCopy: number;
  conflicts: number;
} {
  let copied = 0;
  let skipped = 0;
  let wouldCopy = 0;
  let conflicts = 0;
  for (const file of planned) {
    if (file.status === 'copied') copied += 1;
    else if (file.status === 'skipped') skipped += 1;
    else if (file.status === 'would_copy') wouldCopy += 1;
    else conflicts += 1;
  }
  return { copied, skipped, wouldCopy, conflicts };
}

/**
 * 按代码清单把 staging workspace 的代码发布到目标仓库。
 *
 * 代码审查报告必须存在且 `verdict === "pass"`，否则拒绝发布。默认 dry-run，
 * 只写 `<runDir>/artifacts/publish-record-ir.json`；`apply` 为 true 时才复制
 * 文件。存在目标冲突时先写记录再抛 `ValueError`，由调用方以退出码 1 结束。
 */
export function publishAutomationCode(
  options: PublishAutomationCodeOptions,
): PublishAutomationCodeResult {
  const runDir = resolve(options.runDir);
  const shouldApply = options.apply === true;

  const review = readArtifact(runDir, REVIEW);
  if (!review.present) {
    throw new ValueError(`发布被拒绝：缺少评审报告 ${artifactPath(runDir, REVIEW)}`);
  }
  if (!review.valid || review.data === null) {
    throw new ValueError(`发布被拒绝：无效的评审报告 ${artifactPath(runDir, REVIEW)}`);
  }
  if (review.data['verdict'] !== 'pass') {
    throw new ValueError(
      `发布被拒绝：评审结论不是 pass（${String(review.data['verdict'] ?? '<missing>')}）`,
    );
  }

  const manifestState = readArtifact(runDir, MANIFEST);
  if (!manifestState.present) {
    throw new ValueError(`发布被拒绝：缺少代码清单 ${artifactPath(runDir, MANIFEST)}`);
  }
  if (!manifestState.valid || manifestState.data === null) {
    throw new ValueError(`发布被拒绝：无效的代码清单 ${artifactPath(runDir, MANIFEST)}`);
  }
  const manifest = manifestState.data;

  const executionPath = artifactPath(runDir, EXECUTION);
  if (!isFile(executionPath)) {
    throw new ValueError(`发布被拒绝：缺少执行报告 ${executionPath}`);
  }

  const planState = readArtifact(runDir, PLAN);
  const plan = planState.valid ? planState.data : null;

  const codeRoot = resolveCodeRoot(runDir, manifest, plan);
  const targetRoot = resolveTargetRoot(runDir, options, plan, codeRoot);

  const planned = planFiles(runDir, manifest, codeRoot, targetRoot);
  if (shouldApply) {
    for (const file of planned) {
      if (file.status !== 'would_copy') continue;
      copyAtomic(file.sourcePath, file.targetPath);
      file.status = 'copied';
      file.targetHash = sha256File(file.targetPath);
    }
  }

  const counts = countStatuses(planned);
  const files = planned.map((file) => ({
    path: file.path,
    source_hash: file.sourceHash,
    target_hash: file.targetHash,
    status: file.status,
  }));
  const summary = {
    total: planned.length,
    copied: counts.copied,
    skipped: counts.skipped,
    would_copy: counts.wouldCopy,
    conflicts: counts.conflicts,
  };

  const core: Dict = {
    artifact_type: 'publish_record_ir',
    run_dir: runDir,
    target_root: targetRoot,
    applied: shouldApply,
    files,
    summary,
  };
  const coreDigest = sha256Text(canonicalJson(core));
  const artifactId = `PUBIR-${coreDigest.slice('sha256:'.length, 'sha256:'.length + 12)}`;

  const sourceRefs: Dict[] = [];
  for (const ref of [
    artifactRef(runDir, MANIFEST, 'code_manifest'),
    artifactRef(runDir, PLAN, 'automation_plan_ir'),
    artifactRef(runDir, REVIEW, 'automation_review_report'),
    artifactRef(runDir, EXECUTION, 'execution_report_ir'),
    artifactRef(runDir, COVERAGE, 'automation_coverage_ir'),
  ]) {
    if (ref !== null) sourceRefs.push(ref);
  }

  const runPath = join(runDir, 'run.json');
  let runData: Dict | null = null;
  if (isFile(runPath)) {
    try {
      runData = loadJson(runPath);
    } catch {
      runData = null;
    }
  }
  const projectId =
    firstString(
      plan?.['project_id'],
      manifest['project_id'],
      review.data['project_id'],
      runData?.['project_id'],
    ) ?? 'unknown';
  const taskId =
    firstString(
      plan?.['task_id'],
      manifest['task_id'],
      review.data['task_id'],
      runData?.['task_id'],
    ) ?? 'unknown';

  const record: Dict = {
    artifact_id: artifactId,
    artifact_type: 'publish_record_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: sourceRefs,
    created_by: 'publish-automation-code',
    created_at: utcNow(),
    version: 1,
    content_hash: '',
    status: counts.conflicts === 0 && shouldApply ? 'published' : 'draft',
    quality_status:
      counts.conflicts > 0 ? 'failed' : shouldApply ? 'passed' : 'pending',
    run_dir: runDir,
    target_root: targetRoot,
    applied: shouldApply,
    files,
    summary,
  };
  record['content_hash'] = sha256Text(canonicalJson(stripTimestamps(record)));

  const recordPath = artifactPath(runDir, RECORD);
  writeJsonAtomic(recordPath, record);

  if (counts.conflicts > 0) {
    throw new ValueError(
      `发布存在目标冲突：${counts.conflicts} 个文件未覆盖，详见 ${recordPath}`,
    );
  }

  return {
    recordPath,
    record,
    applied: shouldApply,
    copied: counts.copied,
    skipped: counts.skipped,
    conflicts: counts.conflicts,
  };
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

function gatePasses(runDir: string, gate: string): 'pass' | 'missing' | 'fail' {
  const path = join(runDir, 'gates', `${gate}.json`);
  if (!isFile(path)) return 'missing';
  try {
    return loadJson(path)['status'] === 'pass' ? 'pass' : 'fail';
  } catch {
    return 'fail';
  }
}

function stageGateProblems(runDir: string): string[] {
  const problems: string[] = [];
  for (const family of STAGE_GATE_FAMILIES) {
    const missing: string[] = [];
    const failed: string[] = [];
    for (const gate of family) {
      const state = gatePasses(runDir, gate);
      if (state === 'missing') missing.push(gate);
      else if (state === 'fail') failed.push(gate);
    }
    if (missing.length === 0 && failed.length === 0) return [];
    problems.push(
      `${family[0]}..${family[family.length - 1]}` +
        `（缺失：${missing.length > 0 ? missing.join(', ') : '无'}；` +
        `未通过：${failed.length > 0 ? failed.join(', ') : '无'}）`,
    );
  }
  return problems;
}

function reviewFindings(data: Dict, blockers: string[], warnings: string[]): void {
  const findings = Array.isArray(data['findings']) ? data['findings'] : [];
  for (const finding of findings) {
    if (!isDict(finding)) continue;
    const severity = String(finding['severity'] ?? '').toLowerCase();
    const code = String(finding['code'] ?? finding['type'] ?? 'unknown');
    const message = String(finding['message'] ?? '').trim();
    const detail = message ? `${code}: ${message}` : code;
    if (severity === 'blocker') {
      blockers.push(`review_finding_blocker: ${detail}`);
    } else if (severity === 'warning') {
      warnings.push(`review_finding_warning: ${detail}`);
    }
  }
}

function checkPublishRecord(
  runDir: string,
  record: Dict,
  blockers: string[],
  warnings: string[],
): void {
  if (record['applied'] !== true) {
    blockers.push('publish_record_not_applied');
    warnings.push('publish_record_dry_run');
  }

  const targetRootValue = record['target_root'];
  const targetRoot =
    typeof targetRootValue === 'string' && targetRootValue.trim() !== ''
      ? resolve(runDir, targetRootValue)
      : null;
  if (targetRoot === null) {
    blockers.push('publish_record_target_root_invalid');
  }

  const files = record['files'];
  if (!Array.isArray(files)) {
    blockers.push('publish_record_files_invalid');
    return;
  }

  for (const file of files) {
    if (!isDict(file)) {
      blockers.push('publish_record_file_invalid');
      continue;
    }
    const relativePath = nonEmptyString(file['path']) ?? '<unknown>';
    const status = file['status'];
    if (typeof status !== 'string' || !APPLIED_FILE_STATUSES.has(status)) {
      blockers.push(`publish_file_not_applied: ${relativePath}: ${String(status ?? '<missing>')}`);
    }

    const targetHash = file['target_hash'];
    if (typeof targetHash !== 'string' || targetHash.trim() === '') {
      blockers.push(`publish_target_hash_missing: ${relativePath}`);
    }

    if (targetRoot === null || relativePath === '<unknown>') continue;
    const targetPath = resolve(targetRoot, relativePath);
    if (!isWithin(targetRoot, targetPath) || targetPath === targetRoot) {
      blockers.push(`publish_target_path_escape: ${relativePath}`);
      continue;
    }
    if (!isFile(targetPath)) {
      warnings.push(`published_target_missing: ${relativePath}`);
      continue;
    }
    if (typeof targetHash === 'string' && targetHash.trim() !== '') {
      const actualHash = sha256File(targetPath);
      if (actualHash !== targetHash) {
        blockers.push(`publish_target_hash_drift: ${relativePath}`);
      }
    }
  }
}

function checkCoverage(
  coverage: ArtifactState,
  blockers: string[],
  warnings: string[],
): void {
  if (!coverage.present) return;
  if (!coverage.valid || coverage.data === null) {
    blockers.push('invalid_automation_coverage_ir');
    return;
  }
  const obligations = Array.isArray(coverage.data['obligations'])
    ? coverage.data['obligations']
    : [];
  for (const obligation of obligations) {
    if (!isDict(obligation)) continue;
    if (obligation['verified'] === true) continue;
    const disposition = String(obligation['disposition'] ?? '').trim().toLowerCase();
    if (WAIVING_DISPOSITIONS.has(disposition)) continue;
    const risk = String(obligation['risk_level'] ?? obligation['risk'] ?? '').toUpperCase();
    const obligationId = String(
      obligation['obligation_id'] ?? obligation['id'] ?? '<unknown>',
    );
    if (HIGH_RISK.has(risk)) {
      blockers.push(`coverage_unverified: ${obligationId}`);
    } else {
      warnings.push(`coverage_unverified_low_risk: ${obligationId}`);
    }
  }
}

/**
 * 计算 E-G5 发布门禁。
 *
 * 要求：E-G1..E-G4 或 E-C-G1..E-C-G4 全部通过；评审通过；发布记录已 apply；
 * 所有文件为 copied/skipped 且目标哈希未漂移；HIGH/CRITICAL 覆盖义务已验证
 * 或合法豁免。只读，不写 `gates/E-G5.json`。
 */
export function checkAutomationPublishGate(
  runDirInput: string,
): AutomationPublishGateResult {
  const runDir = resolve(runDirInput);
  const blockers: string[] = [];
  const warnings: string[] = [];

  const stageProblems = stageGateProblems(runDir);
  if (stageProblems.length > 0) {
    blockers.push(`stage_gates_not_passed: ${stageProblems.join('；')}`);
  }

  const review = readArtifact(runDir, REVIEW);
  if (!review.present) {
    blockers.push('missing_automation_review_report');
  } else if (!review.valid || review.data === null) {
    blockers.push('invalid_automation_review_report');
  } else {
    const verdict = review.data['verdict'];
    if (verdict !== 'pass') {
      blockers.push(`review_verdict_not_pass: ${String(verdict ?? '<missing>')}`);
    }
    reviewFindings(review.data, blockers, warnings);
  }

  const recordState = readArtifact(runDir, RECORD);
  if (!recordState.present) {
    blockers.push('missing_publish_record_ir');
  } else if (!recordState.valid || recordState.data === null) {
    blockers.push('invalid_publish_record_ir');
  } else {
    checkPublishRecord(runDir, recordState.data, blockers, warnings);
  }

  checkCoverage(readArtifact(runDir, COVERAGE), blockers, warnings);

  const finalBlockers = dedupe(blockers);
  return {
    gate: 'E-G5',
    status: finalBlockers.length === 0 ? 'pass' : 'fail',
    blockers: finalBlockers,
    warnings: dedupe(warnings),
    checked_at: utcNow(),
  };
}

/* 与 Python 模块同名的 snake_case 别名，供 CLI/宿主接线使用。 */
export const publish_automation_code = publishAutomationCode;
export const check_automation_publish_gate = checkAutomationPublishGate;
