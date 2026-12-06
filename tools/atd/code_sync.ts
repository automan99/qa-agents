/** 重新哈希已填充的自动化代码并更新 `code-manifest.json`。
 *
 * 本模块只读取代码文件与清单，不创建、删除或修改代码；它把 manifest 中
 * 每个产物的 `content_hash`、`status` 与 `updated_by` 更新到当前磁盘状态，
 * 让 `validate-code` 与 E-G2 看到最新代码。重复运行是幂等的。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  ValueError,
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  writeJsonAtomic,
} from './common.js';
import { isWithin } from './security.js';

export interface SyncAutomationCodeOptions {
  runDir: string;
  /** 默认：`<runDir>/artifacts/code-manifest.json`。 */
  manifestPath?: string;
  /** 默认：`<runDir>/workspace/code`。必须位于 runDir 内。 */
  codeRoot?: string;
}

export interface SyncAutomationCodeResult {
  manifestPath: string;
  manifest: Record<string, unknown>;
  updated: number;
  unchanged: number;
}

type Dict = Record<string, unknown>;

const UPDATED_BY = 'code-sync';
const DEFAULT_MANIFEST = join('artifacts', 'code-manifest.json');
const DEFAULT_CODE_ROOT = join('workspace', 'code');

/** 单/双引号均匹配，并容忍 token 之间的空白。 */
const STUB_RE =
  /pytest\s*\.\s*skip\s*\(\s*(['"])stub:\s*not\s+implemented\1\s*\)/;

/** 计算清单哈希时排除的字段：清单自身哈希与时间戳。 */
const HASH_EXCLUDED_FIELDS = new Set([
  'content_hash',
  'created_at',
  'generated_at',
  'synced_at',
]);

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function resolveArtifactPath(codeRoot: string, artifactPath: string): string {
  if (artifactPath.trim() === '') {
    throw new ValueError(`无效的代码资产路径：${artifactPath}`);
  }
  const candidate = resolve(codeRoot, artifactPath);
  if (!isWithin(codeRoot, candidate)) {
    throw new ValueError(`代码资产必须位于 codeRoot 内：${artifactPath}`);
  }
  return candidate;
}

/** code-manifest 的 content_hash 口径；批准/同步后重算时复用。 */
export function manifestContentHash(manifest: Dict): string {
  const hashable: Dict = {};
  for (const [key, value] of Object.entries(manifest)) {
    if (HASH_EXCLUDED_FIELDS.has(key)) continue;
    hashable[key] = value;
  }
  return sha256Text(canonicalJson(hashable));
}

export function syncAutomationCode(
  options: SyncAutomationCodeOptions,
): SyncAutomationCodeResult {
  const runDir = resolve(options.runDir);
  const manifestPath =
    options.manifestPath !== undefined && options.manifestPath !== ''
      ? resolve(runDir, options.manifestPath)
      : join(runDir, DEFAULT_MANIFEST);
  if (!isFile(manifestPath)) {
    throw new ValueError(`运行缺少代码清单：${manifestPath}`);
  }

  const manifest = loadJson(manifestPath);
  const explicitCodeRoot =
    options.codeRoot !== undefined && options.codeRoot !== ''
      ? resolve(runDir, options.codeRoot)
      : null;
  const manifestCodeRoot =
    typeof manifest['code_root'] === 'string' && manifest['code_root'].trim() !== ''
      ? resolve(runDir, manifest['code_root'])
      : null;
  const codeRoot = explicitCodeRoot ?? manifestCodeRoot ?? join(runDir, DEFAULT_CODE_ROOT);

  if (!isWithin(runDir, codeRoot)) {
    throw new ValueError(`codeRoot 必须位于 runDir 内：${codeRoot}`);
  }

  const rawArtifacts = manifest['artifacts'];
  if (!Array.isArray(rawArtifacts)) {
    throw new ValueError(`代码清单缺少 artifacts 数组：${manifestPath}`);
  }

  let updated = 0;
  let unchanged = 0;
  const artifacts: Dict[] = [];

  for (let index = 0; index < rawArtifacts.length; index += 1) {
    const entry = rawArtifacts[index];
    if (!isDict(entry)) {
      throw new ValueError(`无效的代码清单条目：${index}`);
    }
    const artifactPath = entry['path'];
    if (typeof artifactPath !== 'string' || artifactPath.trim() === '') {
      throw new ValueError(`无效的代码清单条目：${index}`);
    }

    const absolute = resolveArtifactPath(codeRoot, artifactPath);
    if (!isFile(absolute)) {
      throw new ValueError(`运行缺少代码文件：${artifactPath}`);
    }

    const contentHash = sha256File(absolute);
    const next: Dict = {
      ...entry,
      content_hash: contentHash,
      updated_by: UPDATED_BY,
    };

    if (absolute.endsWith('.py')) {
      const source = readFileSync(absolute, 'utf8');
      const priorStatus =
        typeof entry['status'] === 'string' ? entry['status'] : '';
      const contentUnchanged = entry['content_hash'] === contentHash;
      // 内容未变时保留已推进的 validated/verified；代码一改就退回生成态，
      // 由 validate-code / execution 重新推进。
      const keepAssured =
        contentUnchanged &&
        (priorStatus === 'validated' || priorStatus === 'verified');
      if (!keepAssured) {
        next['status'] = STUB_RE.test(source) ? 'scaffolded' : 'generated';
      }
    }

    if (
      entry['content_hash'] !== contentHash ||
      entry['status'] !== next['status']
    ) {
      updated += 1;
    } else {
      unchanged += 1;
    }
    artifacts.push(next);
  }

  manifest['artifacts'] = artifacts;
  manifest['content_hash'] = manifestContentHash(manifest);

  writeJsonAtomic(manifestPath, manifest);

  return { manifestPath, manifest, updated, unchanged };
}

export const sync_automation_code = syncAutomationCode;
