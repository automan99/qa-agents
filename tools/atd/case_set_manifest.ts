/**
 * `case-set-manifest`：声明一个用例集唯一可写的用例源格式。
 *
 * 设计依据：docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md
 *   §13.3「一个用例集一个可写来源」。
 *
 * 约定：
 * - 清单是源码管理文件，不是 run 产物；只写必要的声明字段，不套 run envelope。
 * - `case_count` 统计“用例文件数”，不解析文件内部的用例条数：
 *   同一个文件里写多条用例也只算 1。计数只覆盖清单声明的格式。
 * - `content_hash` 覆盖除 `content_hash` 与 `created_at` 之外的清单字段，
 *   因此同样的输入产生同样的哈希。
 * - 扫描规则与 `case_import` 保持一致：跳过隐藏项、`node_modules`、`.git`，
 *   并排除 `case-set-manifest.json|yaml|yml`。
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  type Stats,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import {
  isDict,
  pyJsonDumps,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
  writeTextAtomic,
} from './common.js';

export const CASE_SET_MANIFEST_VERSION = '2.0';
export const CASE_SET_MANIFEST_ARTIFACT_TYPE = 'case_set_manifest';
export const CASE_SET_MANIFEST_CREATED_BY = 'case-set-manifest';

/** 清单文件名；按此顺序查找。 */
export const CASE_SET_MANIFEST_FILENAMES = [
  'case-set-manifest.json',
  'case-set-manifest.yaml',
  'case-set-manifest.yml',
] as const;

export type CaseSetSourceFormat = 'yaml' | 'json';

export interface CreateCaseSetManifestOptions {
  /** 用例集目录。 */
  sourceRoot: string;
  /** 显式声明 yaml|json；省略时按目录内容推断。 */
  sourceFormat?: CaseSetSourceFormat;
  /** 是否写盘；默认 true。 */
  apply?: boolean;
}

export interface CreateCaseSetManifestResult {
  manifestPath: string;
  manifest: Record<string, unknown>;
}

export interface ValidateCaseSetManifestResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  manifestPath: string | null;
}

/** 清单级冲突；`code` 与 `case_import` 的 `E_DUAL_SOURCE` 保持同名。 */
export class CaseSetManifestError extends Error {
  readonly code: 'E_DUAL_SOURCE' | 'E_MANIFEST_CONFLICT';

  constructor(
    code: 'E_DUAL_SOURCE' | 'E_MANIFEST_CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'CaseSetManifestError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* 扫描                                                                */
/* ------------------------------------------------------------------ */

interface CaseFile {
  abs: string;
  format: CaseSetSourceFormat;
}

function isManifestName(name: string): boolean {
  return (CASE_SET_MANIFEST_FILENAMES as readonly string[]).includes(
    name.toLowerCase(),
  );
}

function candidateFormat(abs: string): CaseSetSourceFormat | null {
  const lower = abs.toLowerCase();
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.json')) return 'json';
  return null;
}

function walkFiles(dir: string, out: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(abs, out);
    } else if (entry.isFile()) {
      out.push(abs);
    }
  }
}

function scanCaseFiles(root: string): CaseFile[] {
  const out: string[] = [];
  walkFiles(root, out);
  const files: CaseFile[] = [];
  for (const abs of out) {
    if (isManifestName(basename(abs))) continue;
    const format = candidateFormat(abs);
    if (format === null) continue;
    files.push({ abs, format });
  }
  files.sort((a, b) => a.abs.localeCompare(b.abs));
  return files;
}

function countFormat(files: CaseFile[], format: CaseSetSourceFormat): number {
  return files.filter((file) => file.format === format).length;
}

/* ------------------------------------------------------------------ */
/* 清单读写                                                            */
/* ------------------------------------------------------------------ */

interface ExistingManifest {
  path: string;
  data: Record<string, unknown>;
}

function parseManifestFile(path: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    const text = readFileSync(path, 'utf8');
    parsed = path.toLowerCase().endsWith('.json')
      ? JSON.parse(text)
      : parseYaml(text);
  } catch (error) {
    throw new ValueError(
      `用例集清单无法解析：${path}（${(error as Error).message}）`,
    );
  }
  if (!isDict(parsed)) {
    throw new ValueError(`用例集清单必须是对象：${path}`);
  }
  return parsed;
}

function findManifestPaths(root: string): string[] {
  return CASE_SET_MANIFEST_FILENAMES.map((name) => join(root, name)).filter(
    (path) => existsSync(path),
  );
}

function readExistingManifest(root: string): ExistingManifest | null {
  const paths = findManifestPaths(root);
  if (paths.length === 0) return null;
  if (paths.length > 1) {
    throw new CaseSetManifestError(
      'E_DUAL_SOURCE',
      `同一目录存在多个用例集清单（E_DUAL_SOURCE）：${paths.join(', ')}`,
    );
  }
  const path = paths[0];
  return { path, data: parseManifestFile(path) };
}

function writeManifest(path: string, manifest: Record<string, unknown>): void {
  if (path.toLowerCase().endsWith('.json')) {
    writeJsonAtomic(path, manifest);
    return;
  }
  // 已有 .yaml/.yml 清单时保持原格式，避免同时出现两份清单。
  const text = stringifyYaml(manifest);
  writeTextAtomic(path, text.endsWith('\n') ? text : `${text}\n`);
}

/** 哈希只覆盖声明字段，排除自引用与时间戳。 */
function manifestContentHash(manifest: Record<string, unknown>): string {
  const hashable: Record<string, unknown> = { ...manifest };
  delete hashable['content_hash'];
  delete hashable['created_at'];
  return sha256Text(pyJsonDumps(hashable, { sortKeys: true }));
}

/* ------------------------------------------------------------------ */
/* 创建                                                                */
/* ------------------------------------------------------------------ */

function requireSourceDirectory(sourceRoot: string): string {
  if (typeof sourceRoot !== 'string' || sourceRoot.trim() === '') {
    throw new ValueError('sourceRoot 不能为空');
  }
  const resolved = resolve(sourceRoot);
  let stat: Stats;
  try {
    stat = statSync(resolved);
  } catch {
    throw new ValueError(`用例集目录不存在：${sourceRoot}`);
  }
  if (!stat.isDirectory()) {
    throw new ValueError(`sourceRoot 必须是目录：${sourceRoot}`);
  }
  return resolved;
}

export function createCaseSetManifest(
  options: CreateCaseSetManifestOptions,
): CreateCaseSetManifestResult {
  if (
    options.sourceFormat !== undefined &&
    options.sourceFormat !== 'yaml' &&
    options.sourceFormat !== 'json'
  ) {
    throw new ValueError(`不支持的 sourceFormat：${String(options.sourceFormat)}`);
  }

  const root = requireSourceDirectory(options.sourceRoot);
  const files = scanCaseFiles(root);
  const yamlCount = countFormat(files, 'yaml');
  const jsonCount = countFormat(files, 'json');

  let format: CaseSetSourceFormat;
  if (options.sourceFormat !== undefined) {
    format = options.sourceFormat;
    const count = format === 'yaml' ? yamlCount : jsonCount;
    if (count === 0) {
      throw new ValueError(
        `sourceRoot 下没有 ${format} 用例文件：${options.sourceRoot}`,
      );
    }
  } else if (yamlCount > 0 && jsonCount > 0) {
    throw new CaseSetManifestError(
      'E_DUAL_SOURCE',
      '同一用例集同时存在 YAML 与 JSON 用例源（E_DUAL_SOURCE），请显式指定 sourceFormat 或移除其中一侧',
    );
  } else if (yamlCount > 0) {
    format = 'yaml';
  } else if (jsonCount > 0) {
    format = 'json';
  } else {
    throw new ValueError(`未找到用例源文件：${options.sourceRoot}`);
  }

  const existing = readExistingManifest(root);
  let manifestPath: string;
  if (existing !== null) {
    const declared = existing.data['source_format'];
    if (declared !== undefined && declared !== format) {
      throw new CaseSetManifestError(
        'E_MANIFEST_CONFLICT',
        `已有用例集清单声明 source_format=${String(declared)}，与检测到的 ${format} 不一致：${existing.path}`,
      );
    }
    manifestPath = existing.path;
  } else {
    manifestPath = join(root, 'case-set-manifest.json');
  }

  const manifest: Record<string, unknown> = {
    artifact_type: CASE_SET_MANIFEST_ARTIFACT_TYPE,
    source_format: format,
    source_root: '.',
    schema_version: CASE_SET_MANIFEST_VERSION,
    case_count: format === 'yaml' ? yamlCount : jsonCount,
    created_by: CASE_SET_MANIFEST_CREATED_BY,
    created_at: utcNow(),
  };
  manifest['content_hash'] = manifestContentHash(manifest);

  if (options.apply !== false) {
    writeManifest(manifestPath, manifest);
  }
  return { manifestPath, manifest };
}

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

const KNOWN_MANIFEST_KEYS = new Set([
  'artifact_type',
  'source_format',
  'source_root',
  'schema_version',
  'case_count',
  'created_by',
  'created_at',
  'content_hash',
]);

function isPathInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  if (rel === '') return true;
  if (isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

export function validateCaseSetManifest(
  sourceRoot: string,
): ValidateCaseSetManifestResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (typeof sourceRoot !== 'string' || sourceRoot.trim() === '') {
    return {
      ok: false,
      errors: ['sourceRoot 不能为空'],
      warnings,
      manifestPath: null,
    };
  }

  const root = resolve(sourceRoot);
  let rootStat: Stats;
  try {
    rootStat = statSync(root);
  } catch {
    return {
      ok: false,
      errors: [`用例集目录不存在：${sourceRoot}`],
      warnings,
      manifestPath: null,
    };
  }
  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      errors: [`sourceRoot 必须是目录：${sourceRoot}`],
      warnings,
      manifestPath: null,
    };
  }

  const manifestPaths = findManifestPaths(root);
  if (manifestPaths.length === 0) {
    return {
      ok: false,
      errors: [`未找到用例集清单：${sourceRoot}`],
      warnings,
      manifestPath: null,
    };
  }
  const manifestPath = manifestPaths[0];
  if (manifestPaths.length > 1) {
    errors.push(
      `同一目录存在多个用例集清单（E_DUAL_SOURCE）：${manifestPaths.join(', ')}`,
    );
  }

  let manifest: Record<string, unknown>;
  try {
    manifest = parseManifestFile(manifestPath);
  } catch (error) {
    return {
      ok: false,
      errors: [(error as Error).message],
      warnings,
      manifestPath,
    };
  }

  const declaredFormat = manifest['source_format'];
  let format: CaseSetSourceFormat | null = null;
  if (declaredFormat === 'yaml' || declaredFormat === 'json') {
    format = declaredFormat;
  } else {
    errors.push(
      `清单 source_format 只能是 yaml 或 json：${String(declaredFormat)}`,
    );
  }

  let scanRoot: string | null = null;
  const declaredRoot = manifest['source_root'];
  if (typeof declaredRoot !== 'string' || declaredRoot.trim() === '') {
    errors.push('清单缺少有效的 source_root');
  } else if (isAbsolute(declaredRoot)) {
    errors.push(`source_root 必须是相对路径：${declaredRoot}`);
  } else {
    const target = resolve(root, declaredRoot);
    if (!isPathInside(root, target)) {
      errors.push(`source_root 解析后落在用例集目录之外：${declaredRoot}`);
    } else {
      let targetStat: Stats | undefined;
      try {
        targetStat = statSync(target);
      } catch {
        errors.push(`source_root 目录不存在：${declaredRoot}`);
      }
      if (targetStat !== undefined && !targetStat.isDirectory()) {
        errors.push(`source_root 必须是目录：${declaredRoot}`);
      } else if (targetStat !== undefined) {
        scanRoot = target;
      }
    }
  }

  if (scanRoot !== null) {
    let files: CaseFile[] = [];
    try {
      files = scanCaseFiles(scanRoot);
    } catch (error) {
      errors.push(`扫描用例源失败：${(error as Error).message}`);
    }
    const yamlCount = countFormat(files, 'yaml');
    const jsonCount = countFormat(files, 'json');
    if (yamlCount > 0 && jsonCount > 0) {
      errors.push(
        '同一用例集同时存在 YAML 与 JSON 用例源（E_DUAL_SOURCE），无法确定唯一可写来源',
      );
    }
    if (format !== null) {
      const actualCount = countFormat(files, format);
      if (actualCount === 0) {
        errors.push(`未找到 ${format} 格式的用例文件`);
      }
      const declaredCount = manifest['case_count'];
      if (
        declaredCount === undefined ||
        declaredCount === null ||
        declaredCount === ''
      ) {
        warnings.push('清单缺少 case_count');
      } else if (
        typeof declaredCount !== 'number' ||
        !Number.isInteger(declaredCount) ||
        declaredCount < 0
      ) {
        errors.push(`case_count 必须是非负整数：${String(declaredCount)}`);
      } else if (declaredCount !== actualCount) {
        errors.push(
          `case_count=${declaredCount} 与实际用例文件数 ${actualCount} 不一致`,
        );
      }
    }
  }

  if (manifest['content_hash'] === undefined) {
    warnings.push('清单缺少 content_hash');
  }

  for (const key of Object.keys(manifest).sort()) {
    if (!KNOWN_MANIFEST_KEYS.has(key)) {
      warnings.push(`清单包含未知字段：${key}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    manifestPath,
  };
}
