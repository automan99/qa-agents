/**
 * 封存自动化基线。
 *
 * 只有对应的 E-G5 / E-C-G5 发布门禁通过后，才把运行的自动化产物与代码复制
 * 到不可变基线目录，并写 `automation-baseline-manifest.json`。基线的每个
 * 复制文件都记录 sha256；再次封存到同一目录会失败。
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { automationGateFor, readAutomationProfile } from './automation_profile.js';
import type { AutomationProfile } from './automation_profile.js';
import {
  isDict,
  loadJson,
  pyRepr,
  sha256File,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { ANCILLARY_FILES } from './lifecycle.js';
import { runLock } from './locking.js';
import { safeJoinWithin } from './security.js';

type Dict = Record<string, unknown>;

export const AUTOMATION_BASELINE_MANIFEST = 'automation-baseline-manifest.json';

const ARTIFACTS_DIR = 'artifacts';
const CODE_DIR = join('workspace', 'code');
const CODE_MANIFEST = 'code-manifest.json';
const EXECUTION_REPORT = 'execution-report-ir.json';
const REVIEW_REPORT = 'automation-review-report.json';
const ENVIRONMENT_PROFILE = 'environment-profile-ir.json';
const CHANGE_SET = 'automation-change-set.json';

export interface SealAutomationBaselineOptions {
  runDir: string;
  baselineDir: string;
  gate?: 'E-G5' | 'E-C-G5';
}

export interface SealAutomationBaselineResult {
  baselineDir: string;
  manifestPath: string;
  manifest: Record<string, unknown>;
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function requireJson(path: string, label: string): Dict {
  if (!isFile(path)) {
    throw new ValueError(`缺少${label}：${path}`);
  }
  return loadJson(path);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function relativePosix(parent: string, child: string): string {
  let relative = child.slice(parent.length);
  while (relative.startsWith('/') || relative.startsWith('\\')) {
    relative = relative.slice(1);
  }
  return relative.split('\\').join('/');
}

function walkFiles(root: string): string[] {
  const files: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  return files.sort();
}

/** 代码清单中的相对路径统一为 posix 形式。 */
function posix(parts: string[]): string {
  return parts
    .join('/')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+/, '');
}

function gateForRun(
  profile: AutomationProfile | null,
  requested?: 'E-G5' | 'E-C-G5',
): 'E-G5' | 'E-C-G5' {
  if (requested !== undefined) return requested;
  const derived = automationGateFor(profile, 'publish');
  if (derived === 'E-G5' || derived === 'E-C-G5') return derived;
  throw new ValueError(
    '无法确定自动化发布门禁：run.json 缺少可用的 automation profile，请显式指定 gate',
  );
}

function requirePassingGate(
  runDir: string,
  gate: 'E-G5' | 'E-C-G5',
): Dict {
  const gatePath = join(runDir, 'gates', `${gate}.json`);
  if (!isFile(gatePath)) {
    throw new ValueError(`缺少必需的门禁结果：${gate}`);
  }
  const result = loadJson(gatePath);
  if (result['status'] !== 'pass') {
    throw new ValueError(
      `必需的门禁 ${gate} 结果为 ${pyRepr(result['status'])}，不是 'pass'`,
    );
  }
  return result;
}

function copyArtifacts(runDir: string, baselineDir: string): void {
  const source = join(runDir, ARTIFACTS_DIR);
  if (!isDirectory(source)) {
    throw new ValueError(`缺少自动化产物目录：${source}`);
  }
  const target = join(baselineDir, ARTIFACTS_DIR);
  mkdirSync(target, { recursive: true });
  for (const name of readdirSync(source).sort()) {
    if (!name.endsWith('.json')) continue;
    if (ANCILLARY_FILES.has(name)) continue;
    copyFileSync(join(source, name), join(target, name));
  }
}

function copyCode(runDir: string, baselineDir: string): void {
  const source = join(runDir, CODE_DIR);
  if (!isDirectory(source)) {
    throw new ValueError(`缺少自动化代码目录：${source}`);
  }
  cpSync(source, join(baselineDir, CODE_DIR), { recursive: true });
}

function incrementalFields(
  runDir: string,
  gate: 'E-G5' | 'E-C-G5',
): { parent_baseline_id: string | null; change_set_hash: string | null } {
  if (gate !== 'E-C-G5') {
    return { parent_baseline_id: null, change_set_hash: null };
  }
  const changeSetPath = join(runDir, ARTIFACTS_DIR, CHANGE_SET);
  const changeSet = requireJson(
    changeSetPath,
    '增量变更集 automation-change-set.json',
  );
  const parent = nonEmptyString(changeSet['baseline_dir']);
  if (parent === null) {
    throw new ValueError('automation-change-set.json 缺少 baseline_dir');
  }
  // 记录复制后文件的 sha256 口径，使验证者能从基线内保留的变更集重算。
  return {
    parent_baseline_id: parent,
    change_set_hash: sha256File(changeSetPath),
  };
}

function firstExecutionRun(execution: Dict): Dict | null {
  const runs = Array.isArray(execution['runs']) ? execution['runs'] : [];
  for (const run of runs) {
    if (isDict(run)) return run;
  }
  return null;
}

function environmentFingerprintOf(
  runDir: string,
  executionRun: Dict | null,
): string | null {
  const profilePath = join(runDir, ARTIFACTS_DIR, ENVIRONMENT_PROFILE);
  if (isFile(profilePath)) {
    const profile = loadJson(profilePath);
    return (
      nonEmptyString(profile['fingerprint']) ??
      nonEmptyString(profile['environment_fingerprint']) ??
      sha256File(profilePath)
    );
  }
  return executionRun === null
    ? null
    : nonEmptyString(executionRun['env_fingerprint']);
}

function sealAutomationBaselineLocked(
  runDir: string,
  baselineDir: string,
  requestedGate?: 'E-G5' | 'E-C-G5',
): SealAutomationBaselineResult {
  if (existsSync(baselineDir)) {
    throw new ValueError(`基线已存在：${baselineDir}`);
  }

  const run = requireJson(join(runDir, 'run.json'), 'run.json');
  const profile = readAutomationProfile(run);
  const gate = gateForRun(profile, requestedGate);
  requirePassingGate(runDir, gate);

  const runId = nonEmptyString(run['run_id']);
  if (runId === null) {
    throw new ValueError('run.json 缺少 run_id');
  }

  // 先校验所有必需产物存在，避免写出半套基线。
  const codeManifest = requireJson(
    join(runDir, ARTIFACTS_DIR, CODE_MANIFEST),
    '代码清单 code-manifest.json',
  );
  const execution = requireJson(
    join(runDir, ARTIFACTS_DIR, EXECUTION_REPORT),
    '执行报告 execution-report-ir.json',
  );
  requireJson(
    join(runDir, ARTIFACTS_DIR, REVIEW_REPORT),
    '自动化评审报告 automation-review-report.json',
  );
  const incremental = incrementalFields(runDir, gate);

  // 复制前先确认清单引用的每个代码文件都存在，避免留下半套基线目录。
  const codeRoot = join(runDir, CODE_DIR);
  const codeEntries: Array<{ path: string; contentHash: string | null }> = [];
  const artifacts = Array.isArray(codeManifest['artifacts'])
    ? codeManifest['artifacts']
    : [];
  for (const artifact of artifacts) {
    if (!isDict(artifact)) continue;
    const path = nonEmptyString(artifact['path']);
    if (path === null) continue;
    if (!isFile(join(codeRoot, path))) {
      throw new ValueError(`代码清单引用了缺失文件：${path}`);
    }
    codeEntries.push({
      path,
      contentHash: nonEmptyString(artifact['content_hash']),
    });
  }
  if (codeEntries.length === 0) {
    throw new ValueError('code-manifest.json 未列出任何自动化代码文件');
  }

  mkdirSync(baselineDir, { recursive: true });
  copyArtifacts(runDir, baselineDir);
  copyCode(runDir, baselineDir);

  const files: Dict[] = [];
  for (const path of walkFiles(baselineDir)) {
    const relative = relativePosix(baselineDir, path);
    if (relative === AUTOMATION_BASELINE_MANIFEST) continue;
    files.push({ path: relative, sha256: sha256File(path) });
  }

  const codeFiles: Dict[] = [];
  for (const entry of codeEntries) {
    const sourcePath = posix([CODE_DIR, entry.path]);
    const target = join(baselineDir, sourcePath);
    if (!isFile(target)) {
      throw new ValueError(`基线缺少代码文件：${entry.path}`);
    }
    codeFiles.push({
      path: entry.path,
      source_path: sourcePath,
      sha256: sha256File(target),
      content_hash: entry.contentHash,
    });
  }

  const copiedArtifactHash = (name: string): string => {
    const path = join(baselineDir, ARTIFACTS_DIR, name);
    if (!isFile(path)) {
      throw new ValueError(`基线缺少产物：${name}`);
    }
    return sha256File(path);
  };

  const executionRun = firstExecutionRun(execution);
  // 优先保存执行证据记录的 code_manifest_hash，使执行结果与基线可互相追溯；
  // 缺失时退回复制后的 code-manifest 文件哈希。
  const codeManifestHash =
    (executionRun === null
      ? null
      : nonEmptyString(executionRun['code_manifest_hash'])) ??
    copiedArtifactHash(CODE_MANIFEST);
  const adapter =
    nonEmptyString(run['provider']) ??
    (executionRun === null ? null : nonEmptyString(executionRun['adapter'])) ??
    profile?.execution_adapter ??
    'unknown';
  const adapterVersion =
    nonEmptyString(run['provider_version']) ??
    (executionRun === null
      ? null
      : nonEmptyString(executionRun['adapter_version']));

  const manifest: Dict = {
    artifact_type: 'automation_baseline_manifest',
    schema_version: '1.0',
    baseline_id: basename(baselineDir),
    run_id: runId,
    created_at: utcNow(),
    assurance_scope: nonEmptyString(run['assurance_scope']),
    files,
    code_files: codeFiles,
    code_manifest_hash: codeManifestHash,
    execution_report_hash: copiedArtifactHash(EXECUTION_REPORT),
    review_report_hash: copiedArtifactHash(REVIEW_REPORT),
    environment_fingerprint: environmentFingerprintOf(runDir, executionRun),
    adapter,
    adapter_version: adapterVersion,
    parent_baseline_id: incremental.parent_baseline_id,
    change_set_hash: incremental.change_set_hash,
  };

  const manifestPath = join(baselineDir, AUTOMATION_BASELINE_MANIFEST);
  writeJsonAtomic(manifestPath, manifest);
  return { baselineDir, manifestPath, manifest };
}

export function sealAutomationBaseline(
  options: SealAutomationBaselineOptions,
): SealAutomationBaselineResult {
  const runDir = resolve(options.runDir);
  const baselineDir = resolve(options.baselineDir);
  return runLock(runDir, () =>
    sealAutomationBaselineLocked(runDir, baselineDir, options.gate),
  );
}

export interface VerifyAutomationBaselineOptions {
  baselineDir: string;
  targetRoot?: string;
}

export interface VerifyAutomationBaselineResult {
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  descriptorPath: string | null;
}

/**
 * 只读兼容 wrapper：校验 A.1 封存基线 manifest 与其复制的文件、可选目标仓库
 * 是否漂移。旧 `automation-baseline-ir` 描述符不再写入；本函数只读取
 * `automation-baseline-manifest.json`，是 `verify-automation-baseline` 的
 * 读取兼容层。
 */
export function verifyAutomationBaseline(
  options: VerifyAutomationBaselineOptions,
): VerifyAutomationBaselineResult {
  const baselineDir = resolve(options.baselineDir);
  const descriptorPath = join(baselineDir, AUTOMATION_BASELINE_MANIFEST);
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (!isFile(descriptorPath)) {
    return {
      status: 'fail',
      blockers: ['missing_automation_baseline_manifest'],
      warnings,
      descriptorPath: null,
    };
  }
  const manifest = loadJson(descriptorPath);

  const files = Array.isArray(manifest['files']) ? manifest['files'] : [];
  for (const entry of files) {
    if (!isDict(entry)) {
      blockers.push('automation_baseline_files_entry_invalid');
      continue;
    }
    const relative = nonEmptyString(entry['path']);
    if (relative === null) {
      blockers.push('automation_baseline_file_path_missing');
      continue;
    }
    let target: string;
    try {
      target = safeJoinWithin(baselineDir, relative);
    } catch {
      blockers.push(`automation_baseline_file_path_escapes_baseline: ${relative}`);
      continue;
    }
    if (!isFile(target)) {
      blockers.push(`automation_baseline_file_missing: ${relative}`);
      continue;
    }
    if (entry['sha256'] !== sha256File(target)) {
      blockers.push(`automation_baseline_file_hash_mismatch: ${relative}`);
    }
  }

  if (
    options.targetRoot !== undefined &&
    options.targetRoot !== null &&
    options.targetRoot !== ''
  ) {
    const targetRoot = resolve(options.targetRoot);
    const codeFiles = Array.isArray(manifest['code_files'])
      ? manifest['code_files']
      : [];
    for (const entry of codeFiles) {
      if (!isDict(entry)) {
        blockers.push('automation_baseline_code_files_entry_invalid');
        continue;
      }
      const relative = nonEmptyString(entry['path']);
      if (relative === null) {
        blockers.push('automation_baseline_code_file_path_missing');
        continue;
      }
      let target: string;
      try {
        target = safeJoinWithin(targetRoot, relative);
      } catch {
        blockers.push(`automation_baseline_target_path_escapes_root: ${relative}`);
        continue;
      }
      if (!isFile(target)) {
        blockers.push(`automation_baseline_target_missing: ${relative}`);
        continue;
      }
      if (entry['sha256'] !== sha256File(target)) {
        blockers.push(`automation_baseline_target_hash_mismatch: ${relative}`);
      }
    }
  }

  return {
    status: blockers.length === 0 ? 'pass' : 'fail',
    blockers,
    warnings,
    descriptorPath,
  };
}
