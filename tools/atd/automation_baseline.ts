/** 自动化基线的封存与校验。
 *
 * `sealAutomationBaseline` 把已成功 apply 的 run 复制为不可变基线，并写入
 * `automation-baseline-ir`；该产物绑定发布记录、代码清单、目标文件哈希与
 * 基线目录，供 E-G5 判定“发布结果已被基线封存”。
 *
 * `verifyAutomationBaseline` 是只读校验：重算描述符内容哈希，从基线副本
 * 重算代码清单/发布记录哈希，并在提供目标仓库时校验目标文件是否漂移。
 */
import { existsSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import {
  ValueError,
  canonicalJson,
  isDict,
  loadJson,
  pyJsonDumps,
  sha256File,
  sha256Text,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import { isWithin } from './security.js';
import { publishBaseline } from './baseline.js';

type Dict = Record<string, unknown>;

export interface SealAutomationBaselineOptions {
  runDir: string;
  baselineDir: string;
}

export interface SealAutomationBaselineResult {
  artifactPath: string;
  descriptorPath: string;
  descriptor: Record<string, unknown>;
}

export interface VerifyAutomationBaselineOptions {
  baselineDir: string;
  /** Optional target repo; when provided, verify target file hashes. */
  targetRoot?: string;
}

export interface VerifyAutomationBaselineResult {
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  descriptorPath: string | null;
}

const ARTIFACTS_DIR = 'artifacts';
const MANIFEST = 'code-manifest.json';
const RECORD = 'publish-record-ir.json';
const BASELINE_ARTIFACT = 'automation-baseline-ir.json';
const BASELINE_DESCRIPTOR = 'automation-baseline.json';
const ARTIFACT_TYPE = 'automation_baseline_ir';
const DESCRIPTOR_TYPE = 'automation_baseline';

/** 参与内容哈希的业务字段；时间戳与 content_hash 本身不参与。 */
const BUSINESS_FIELDS = [
  'baseline_dir',
  'run_id',
  'code_manifest_hash',
  'publish_record_hash',
  'target_root',
  'files',
  'sealed',
] as const;

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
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

/** 基线内容哈希：只覆盖业务字段，忽略 content_hash/created_at/sealed_at。 */
export function baselineContentHash(value: Dict): string {
  const business: Dict = {};
  for (const key of BUSINESS_FIELDS) {
    if (key in value) business[key] = value[key];
  }
  return sha256Text(canonicalJson(business));
}

/** 代码清单的内容哈希口径与 `automation_scaffold` 写入时一致。 */
function codeManifestHashOf(manifest: Dict): string {
  return sha256Text(
    pyJsonDumps(
      { code_root: manifest['code_root'], artifacts: manifest['artifacts'] },
      { sortKeys: true },
    ),
  );
}

/** 发布记录的内容哈希口径与 `publishAutomationCode` 写入时一致。 */
function publishRecordHashOf(record: Dict): string {
  const business: Dict = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'content_hash' || key === 'created_at' || key.endsWith('_at')) {
      continue;
    }
    business[key] = value;
  }
  return sha256Text(canonicalJson(business));
}

function runIdFor(runDir: string, manifest: Dict): string {
  const runPath = join(runDir, 'run.json');
  if (isFile(runPath)) {
    try {
      const run = loadJson(runPath);
      const id = firstString(run['run_id'], run['id']);
      if (id !== null) return id;
    } catch {
      /* 回退到目录名 */
    }
  }
  return firstString(manifest['run_id']) ?? basename(runDir);
}

function descriptorFiles(record: Dict): Dict[] {
  const rawFiles = record['files'];
  if (!Array.isArray(rawFiles)) {
    throw new ValueError('发布记录缺少 files 数组，无法封存基线');
  }
  const files: Dict[] = [];
  for (const file of rawFiles) {
    if (!isDict(file)) {
      throw new ValueError('发布记录包含无效的文件条目，无法封存基线');
    }
    const path = nonEmptyString(file['path']);
    if (path === null) {
      throw new ValueError('发布记录包含缺少 path 的文件条目，无法封存基线');
    }
    const targetHash = nonEmptyString(file['target_hash']);
    if (targetHash === null) {
      throw new ValueError(`发布记录缺少目标哈希：${path}`);
    }
    const kind = file['kind'] === 'keyword' ? 'keyword' : 'test_code';
    files.push({ path, kind, target_hash: targetHash });
  }
  files.sort((a, b) => {
    const left = String(a['path']);
    const right = String(b['path']);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return files;
}

function buildArtifact(
  manifest: Dict,
  business: Dict,
  sealedAt: string,
  contentHash: string,
): Dict {
  const projectId = firstString(manifest['project_id']) ?? 'unknown';
  const taskId = firstString(manifest['task_id']) ?? 'unknown';
  return {
    artifact_id: `ABIR-${contentHash.slice('sha256:'.length, 'sha256:'.length + 12)}`,
    artifact_type: ARTIFACT_TYPE,
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: [
      {
        artifact_type: 'code_manifest',
        path: `${ARTIFACTS_DIR}/${MANIFEST}`,
        content_hash: business['code_manifest_hash'],
      },
      {
        artifact_type: 'publish_record_ir',
        path: `${ARTIFACTS_DIR}/${RECORD}`,
        content_hash: business['publish_record_hash'],
      },
    ],
    created_by: 'seal-automation-baseline',
    created_at: utcNow(),
    version: 1,
    content_hash: contentHash,
    status: 'published',
    quality_status: 'passed',
    ...business,
    sealed_at: sealedAt,
  };
}

/**
 * 把 run 封存为自动化基线。
 *
 * 发布记录必须 `applied` 且无冲突；基线目录与封存产物都不得已存在。
 */
export function sealAutomationBaseline(
  options: SealAutomationBaselineOptions,
): SealAutomationBaselineResult {
  const runDir = resolve(options.runDir);
  const baselineDir = resolve(options.baselineDir);
  const artifactPath = join(runDir, ARTIFACTS_DIR, BASELINE_ARTIFACT);
  const descriptorPath = join(baselineDir, BASELINE_DESCRIPTOR);

  const manifestPath = join(runDir, ARTIFACTS_DIR, MANIFEST);
  const recordPath = join(runDir, ARTIFACTS_DIR, RECORD);
  if (!isFile(manifestPath)) {
    throw new ValueError(`缺少代码清单：${manifestPath}`);
  }
  if (!isFile(recordPath)) {
    throw new ValueError(`缺少发布记录：${recordPath}`);
  }
  const manifest = loadJson(manifestPath);
  const record = loadJson(recordPath);

  if (record['applied'] !== true) {
    throw new ValueError('发布记录未 apply，无法封存基线');
  }
  const summary = isDict(record['summary']) ? record['summary'] : {};
  const conflicts = summary['conflicts'];
  if (typeof conflicts === 'number' && conflicts > 0) {
    throw new ValueError('发布记录存在目标冲突，无法封存基线');
  }
  const rawFiles = Array.isArray(record['files']) ? record['files'] : [];
  for (const file of rawFiles) {
    if (isDict(file) && file['status'] === 'conflict') {
      throw new ValueError('发布记录存在目标冲突，无法封存基线');
    }
  }

  if (existsSync(baselineDir)) {
    throw new ValueError(`基线目录已存在：${baselineDir}`);
  }
  if (existsSync(artifactPath)) {
    throw new ValueError(`自动化基线产物已存在：${artifactPath}`);
  }

  const codeManifestHash = nonEmptyString(manifest['content_hash']);
  if (codeManifestHash === null) {
    throw new ValueError('代码清单缺少 content_hash，无法封存基线');
  }
  const publishRecordHash = nonEmptyString(record['content_hash']);
  if (publishRecordHash === null) {
    throw new ValueError('发布记录缺少 content_hash，无法封存基线');
  }
  const targetRoot = nonEmptyString(record['target_root']);
  if (targetRoot === null) {
    throw new ValueError('发布记录缺少 target_root，无法封存基线');
  }

  const files = descriptorFiles(record);
  const sealedAt = utcNow();
  const business: Dict = {
    baseline_dir: baselineDir,
    run_id: runIdFor(runDir, manifest),
    code_manifest_hash: codeManifestHash,
    publish_record_hash: publishRecordHash,
    target_root: targetRoot,
    files,
    sealed: true,
  };
  const contentHash = baselineContentHash(business);

  // 复用既有基线发布：复制 artifacts/final 并写入 manifest.json（无需门禁）。
  publishBaseline(runDir, baselineDir);

  const descriptor: Dict = {
    artifact_type: DESCRIPTOR_TYPE,
    ...business,
    sealed_at: sealedAt,
    content_hash: contentHash,
  };
  writeJsonAtomic(descriptorPath, descriptor);

  const artifact = buildArtifact(manifest, business, sealedAt, contentHash);
  writeJsonAtomic(artifactPath, artifact);

  return { artifactPath, descriptorPath, descriptor };
}

/**
 * 校验基线描述符、绑定的哈希与（可选）目标文件。
 * 只读，返回结构化 blockers/warnings。
 */
export function verifyAutomationBaseline(
  options: VerifyAutomationBaselineOptions,
): VerifyAutomationBaselineResult {
  const baselineDir = resolve(options.baselineDir);
  const descriptorPath = join(baselineDir, BASELINE_DESCRIPTOR);
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!isFile(descriptorPath)) {
    return {
      status: 'fail',
      blockers: [`missing_automation_baseline_descriptor: ${descriptorPath}`],
      warnings,
      descriptorPath: null,
    };
  }

  let descriptor: Dict;
  try {
    descriptor = loadJson(descriptorPath);
  } catch {
    return {
      status: 'fail',
      blockers: [`invalid_automation_baseline_descriptor: ${descriptorPath}`],
      warnings,
      descriptorPath,
    };
  }

  const declaredHash = nonEmptyString(descriptor['content_hash']);
  if (declaredHash === null || declaredHash !== baselineContentHash(descriptor)) {
    blockers.push('automation_baseline_descriptor_hash_mismatch');
  }
  if (descriptor['artifact_type'] !== DESCRIPTOR_TYPE) {
    warnings.push('automation_baseline_descriptor_artifact_type_unexpected');
  }

  const expectedManifestHash = nonEmptyString(descriptor['code_manifest_hash']);
  const expectedRecordHash = nonEmptyString(descriptor['publish_record_hash']);

  const baselineManifestPath = join(baselineDir, ARTIFACTS_DIR, MANIFEST);
  if (!isFile(baselineManifestPath)) {
    blockers.push('missing_baseline_code_manifest');
  } else {
    try {
      const manifest = loadJson(baselineManifestPath);
      if (
        expectedManifestHash === null ||
        codeManifestHashOf(manifest) !== expectedManifestHash
      ) {
        blockers.push('automation_baseline_code_manifest_hash_mismatch');
      }
    } catch {
      blockers.push('invalid_baseline_code_manifest');
    }
  }

  const baselineRecordPath = join(baselineDir, ARTIFACTS_DIR, RECORD);
  if (!isFile(baselineRecordPath)) {
    blockers.push('missing_baseline_publish_record');
  } else {
    try {
      const record = loadJson(baselineRecordPath);
      if (
        expectedRecordHash === null ||
        publishRecordHashOf(record) !== expectedRecordHash
      ) {
        blockers.push('automation_baseline_publish_record_hash_mismatch');
      }
    } catch {
      blockers.push('invalid_baseline_publish_record');
    }
  }

  const rawFiles = descriptor['files'];
  if (!Array.isArray(rawFiles)) {
    blockers.push('automation_baseline_files_invalid');
  } else {
    const targetRoot = nonEmptyString(options.targetRoot);
    for (const file of rawFiles) {
      if (!isDict(file)) {
        blockers.push('automation_baseline_file_invalid');
        continue;
      }
      const path = nonEmptyString(file['path']);
      if (path === null) {
        blockers.push('automation_baseline_file_path_invalid');
        continue;
      }
      const targetHash = nonEmptyString(file['target_hash']);
      if (targetHash === null) {
        blockers.push(`baseline_target_hash_missing: ${path}`);
        continue;
      }
      if (targetRoot === null) continue;

      const root = resolve(targetRoot);
      const targetPath = resolve(root, ...path.split('/'));
      if (!isWithin(root, targetPath) || targetPath === root) {
        blockers.push(`baseline_target_path_escape: ${path}`);
        continue;
      }
      if (!isFile(targetPath)) {
        blockers.push(`baseline_target_missing: ${path}`);
        continue;
      }
      if (sha256File(targetPath) !== targetHash) {
        blockers.push(`baseline_target_hash_mismatch: ${path}`);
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

export const seal_automation_baseline = sealAutomationBaseline;
export const verify_automation_baseline = verifyAutomationBaseline;
