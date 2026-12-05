/**
 * 发布自动化代码。
 *
 * 按已封存基线里的 `automation-baseline-manifest.json` 把 `code_files[]` 复制到
 * 目标根目录。发布只做文件复制与哈希复核，不做 git 提交、PR 或 push。
 *
 * 安全与一致性约束：
 * - 复制前逐文件校验基线 manifest 记录的 sha256，基线被篡改则拒绝发布；
 * - `target_root` 必须通过 `ATD_ALLOWED_ROOTS` 检查，目标路径必须位于目标根内；
 * - 不覆盖内容不同的既有文件，除非显式 `force`；
 * - 单文件失败即停止，已复制文件保留并记录；
 * - `dryRun` 只计算动作，不写目标文件；
 * - 写入同目录临时文件后 `renameSync`，避免半写文件。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { AUTOMATION_BASELINE_MANIFEST } from './automation_baseline.js';
import {
  isDict,
  loadJson,
  sha256File,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { runLock } from './locking.js';
import { checkPath, isWithin } from './security.js';

type Dict = Record<string, unknown>;

const ARTIFACTS_DIR = 'artifacts';
const PUBLISH_RECORD = 'publish-record.json';

export type PublishAction = 'copied' | 'unchanged' | 'overwritten' | 'failed';

export interface PublishAutomationCodeOptions {
  runDir: string;
  baselineDir: string;
  targetRoot: string;
  force?: boolean;
  dryRun?: boolean;
}

export interface PublishAutomationCodeResult {
  recordPath: string;
  record: Record<string, unknown>;
}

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

function requireRecord(value: unknown, label: string): Dict {
  if (!isDict(value)) {
    throw new ValueError(`${label} 必须是 JSON 对象`);
  }
  return value;
}

/** 在同目录写临时文件后 rename，避免目标文件出现半写状态。 */
function copyFileAtomic(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random()
    .toString(16)
    .slice(2)}`;
  const tmp = join(dirname(target), `.${basename(target)}.${suffix}.tmp`);
  try {
    copyFileSync(source, tmp);
    renameSync(tmp, target);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* 忽略清理失败 */
    }
  }
}

function publishedBy(): string {
  try {
    const name = userInfo().username;
    if (name && name.trim() !== '') return name.trim();
  } catch {
    /* 无用户数据库时回退到环境变量 */
  }
  const env = process.env.USER ?? process.env.USERNAME;
  return env && env.trim() !== '' ? env.trim() : 'operator';
}

interface BaselineFile {
  /** 基线内被复制文件的绝对路径。 */
  absolutePath: string;
  sha256: string;
  /** 发布目标相对 target_root 的路径。 */
  targetRelativePath: string;
}

function loadBaselineManifest(baselineDir: string): Dict {
  const manifestPath = join(baselineDir, AUTOMATION_BASELINE_MANIFEST);
  if (!isFile(manifestPath)) {
    throw new ValueError(`缺少自动化基线 manifest：${manifestPath}`);
  }
  const manifest = requireRecord(loadJson(manifestPath), 'baseline manifest');
  if (manifest['artifact_type'] !== 'automation_baseline_manifest') {
    throw new ValueError(
      `基线 manifest 的 artifact_type 不是 'automation_baseline_manifest'：` +
        `${String(manifest['artifact_type'])}`,
    );
  }
  return manifest;
}

/**
 * 逐文件核对基线 manifest：`files[]` 覆盖基线的全部封存文件，
 * `code_files[]` 决定发布内容。
 */
function loadBaselineFiles(
  baselineDir: string,
  manifest: Dict,
): BaselineFile[] {
  const verify = (
    relativePath: unknown,
    expectedHash: unknown,
    label: string,
  ): string => {
    const rel = nonEmptyString(relativePath);
    const hash = nonEmptyString(expectedHash);
    if (rel === null || hash === null) {
      throw new ValueError(`基线 manifest 的 ${label} 缺少 path/sha256`);
    }
    const absolute = resolve(baselineDir, rel);
    if (!isWithin(baselineDir, absolute)) {
      throw new ValueError(`基线 manifest 的 ${label} 越出基线目录：${rel}`);
    }
    if (!isFile(absolute)) {
      throw new ValueError(`基线缺少文件：${rel}`);
    }
    const actual = sha256File(absolute);
    if (actual !== hash) {
      throw new ValueError(`基线文件哈希不匹配：${rel}`);
    }
    return actual;
  };

  const allFiles = Array.isArray(manifest['files'])
    ? manifest['files'].filter(isDict)
    : [];
  for (const entry of allFiles) {
    verify(entry['path'], entry['sha256'], 'files[]');
  }

  const codeFiles = Array.isArray(manifest['code_files'])
    ? manifest['code_files'].filter(isDict)
    : [];
  if (codeFiles.length === 0) {
    throw new ValueError('基线 manifest 未列出任何 code_files');
  }
  return codeFiles.map((entry) => {
    const sourcePath = nonEmptyString(entry['source_path']);
    const targetRelativePath = nonEmptyString(entry['path']);
    if (sourcePath === null || targetRelativePath === null) {
      throw new ValueError('基线 manifest 的 code_files[] 缺少 path/source_path');
    }
    const sha256 = verify(sourcePath, entry['sha256'], 'code_files[]');
    return {
      absolutePath: resolve(baselineDir, sourcePath),
      sha256,
      targetRelativePath,
    };
  });
}

function publishLocked(
  runDir: string,
  baselineDir: string,
  targetRoot: string,
  force: boolean,
  dryRun: boolean,
): PublishAutomationCodeResult {
  const targetRootResolved = resolve(targetRoot);

  const pathErrors = checkPath(targetRootResolved, 'target_root');
  if (pathErrors.length > 0) {
    throw new ValueError(pathErrors.join('；'));
  }

  const runPath = join(runDir, 'run.json');
  const run = isFile(runPath) ? requireRecord(loadJson(runPath), 'run.json') : {};
  const baselineManifest = loadBaselineManifest(baselineDir);
  const runId =
    nonEmptyString(run['run_id']) ?? nonEmptyString(baselineManifest['run_id']);
  if (runId === null) {
    throw new ValueError('run.json 与基线 manifest 均缺少 run_id');
  }
  const baselineId =
    nonEmptyString(baselineManifest['baseline_id']) ?? basename(baselineDir);

  // 先整体校验基线，避免在发布到一半时才发现来源被篡改。
  const sources = loadBaselineFiles(baselineDir, baselineManifest);

  const files: Dict[] = [];
  let failure: string | null = null;

  for (const source of sources) {
    const relative = source.targetRelativePath;
    const targetPath = resolve(targetRootResolved, relative);
    if (!isWithin(targetRootResolved, targetPath)) {
      throw new ValueError(`目标路径越出 target_root：${relative}`);
    }

    const entry: Dict = {
      source: source.absolutePath,
      target: targetPath,
      source_hash: source.sha256,
      target_hash: null,
      action: 'copied' as PublishAction,
    };

    if (!existsSync(targetPath)) {
      if (dryRun) {
        files.push(entry);
        continue;
      }
      try {
        copyFileAtomic(source.absolutePath, targetPath);
        entry['target_hash'] = sha256File(targetPath);
        if (entry['target_hash'] !== source.sha256) {
          throw new ValueError(`复制后目标哈希不一致：${targetPath}`);
        }
        files.push(entry);
      } catch (error) {
        entry['action'] = 'failed';
        files.push(entry);
        failure = `复制失败：${relative}：${
          error instanceof Error ? error.message : String(error)
        }`;
        break;
      }
      continue;
    }

    if (!isFile(targetPath)) {
      entry['action'] = 'failed';
      files.push(entry);
      failure = `目标不是文件：${targetPath}`;
      break;
    }

    const currentHash = sha256File(targetPath);
    if (currentHash === source.sha256) {
      entry['action'] = 'unchanged';
      entry['target_hash'] = currentHash;
      files.push(entry);
      continue;
    }

    if (!force) {
      entry['action'] = 'failed';
      entry['target_hash'] = currentHash;
      files.push(entry);
      failure =
        `目标文件已存在且内容不同，未使用 --force，拒绝覆盖：${relative}`;
      break;
    }

    if (dryRun) {
      entry['action'] = 'overwritten';
      entry['target_hash'] = null;
      files.push(entry);
      continue;
    }

    try {
      copyFileAtomic(source.absolutePath, targetPath);
      entry['action'] = 'overwritten';
      entry['target_hash'] = sha256File(targetPath);
      if (entry['target_hash'] !== source.sha256) {
        throw new ValueError(`复制后目标哈希不一致：${targetPath}`);
      }
      files.push(entry);
    } catch (error) {
      entry['action'] = 'failed';
      files.push(entry);
      failure = `覆盖失败：${relative}：${
        error instanceof Error ? error.message : String(error)
      }`;
      break;
    }
  }

  const record: Dict = {
    artifact_type: 'publish_record',
    schema_version: '1.0',
    run_id: runId,
    baseline_id: baselineId,
    target_root: targetRootResolved,
    published_at: utcNow(),
    published_by: publishedBy(),
    status: failure === null ? 'published' : 'publish_failed',
    dry_run: dryRun,
    files,
    error: failure,
  };

  const recordPath = join(runDir, ARTIFACTS_DIR, PUBLISH_RECORD);
  writeJsonAtomic(recordPath, record);
  return { recordPath, record };
}

export function publishAutomationCode(
  options: PublishAutomationCodeOptions,
): PublishAutomationCodeResult {
  const runDir = resolve(options.runDir);
  const baselineDir = resolve(options.baselineDir);
  const targetRoot = resolve(options.targetRoot);
  return runLock(runDir, () =>
    publishLocked(
      runDir,
      baselineDir,
      targetRoot,
      options.force === true,
      options.dryRun === true,
    ),
  );
}
