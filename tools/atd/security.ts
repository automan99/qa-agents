/** ATD 确定性工具平面的路径允许列表。
 *
 * 允许列表是可选的：未设置 `ATD_ALLOWED_ROOTS` 时，工具平面保持此前较宽松的
 * 行为；设置后（用 `path.delimiter` 分隔），运行目录、基线和工具输出路径必须
 * 落在某个配置根目录内。
 */
import { homedir } from 'node:os';
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path';

import { ValueError } from './common.js';

export const ALLOWED_ROOTS_ENV = 'ATD_ALLOWED_ROOTS';
export const STRICT_ENV = 'ATD_SECURITY_STRICT';
export const PATH_ARGUMENTS = [
  'run_dir',
  'baseline_dir',
  'baseline',
  'root',
  'out',
  'artifact',
  'report',
] as const;

export function strictMode(): boolean {
  return ['1', 'true', 'yes', 'on'].includes(
    (process.env[STRICT_ENV] ?? '').trim().toLowerCase(),
  );
}

function strictWithoutRoots(purpose: string): string {
  return (
    `${purpose} 被拒绝：已设置 ${STRICT_ENV}，但 ` +
    `${ALLOWED_ROOTS_ENV} 为空`
  );
}

/** 复刻 Python `Path.expanduser()` 的常见用法。 */
function expandUser(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return resolve(homedir(), value.slice(2));
  }
  return value;
}

export function allowedRoots(): string[] {
  const raw = process.env[ALLOWED_ROOTS_ENV] ?? '';
  const roots: string[] = [];
  for (const item of raw.split(delimiter)) {
    const trimmed = item.trim();
    if (trimmed) {
      roots.push(resolve(expandUser(trimmed)));
    }
  }
  return roots;
}

/** 等价于 Python `Path(path).resolve().relative_to(Path(root).resolve())`。 */
export function isWithin(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  if (rel === '') return true;
  if (isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith('..' + sep);
}

/** 跨平台的绝对路径判定：POSIX `/x`、Windows `C:\x` 与 `\x` 都算绝对。 */
const ABSOLUTE_SEGMENT_RE = /^(?:[A-Za-z]:[\\/]|[\\/])/;

/** 相对路径中是否含有 `..` 段（`a/../b` 也拒绝，不做归一化）。 */
function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]+/).some((part) => part === '..');
}

/**
 * 把不可信的相对路径段安全地拼到根目录下。
 *
 * 拒绝绝对路径与任何 `..` 段，并在拼接后再做一次包含检查，防止平台差异或
 * 空段绕过。越界时抛出 `ValueError`；调用方应把它转成 gate blocker / 报告项，
 * 而不是直接使用返回路径。
 */
export function safeJoinWithin(root: string, ...segments: string[]): string {
  for (const segment of segments) {
    if (
      ABSOLUTE_SEGMENT_RE.test(segment) ||
      isAbsolute(segment) ||
      hasParentSegment(segment)
    ) {
      throw new ValueError(`路径越界：${segment}`);
    }
  }
  const target = resolve(resolve(root), ...segments);
  if (!isWithin(root, target)) {
    throw new ValueError(`路径越界：${segments.join('/')}`);
  }
  return target;
}

export function checkPath(path: string, purpose = 'path'): string[] {
  const roots = allowedRoots();
  if (roots.length === 0) {
    return strictMode() ? [strictWithoutRoots(purpose)] : [];
  }
  const resolved = resolve(expandUser(path));
  if (roots.some((root) => isWithin(root, resolved))) {
    return [];
  }
  return [
    `${purpose} 不在允许的根目录内：${resolved}` +
      `（允许：${roots.join(', ')}）`,
  ];
}

/** 校验 argparse 命名空间中已知的路径参数。 */
export function enforceArgs(args: Record<string, unknown>): string[] {
  if (allowedRoots().length === 0) {
    return strictMode() ? [strictWithoutRoots('工具平面')] : [];
  }
  const errors: string[] = [];
  for (const name of PATH_ARGUMENTS) {
    const value = args[name];
    // Python 真值：None/空字符串/0/空容器不校验。
    if (!value) continue;
    errors.push(...checkPath(String(value), name));
  }
  return errors;
}

/* 与 Python 模块同名的 snake_case 别名，供 CLI 等调用方使用。 */
export const strict_mode = strictMode;
export const allowed_roots = allowedRoots;
export const is_within = isWithin;
export const safe_join_within = safeJoinWithin;
export const check_path = checkPath;
export const enforce_args = enforceArgs;
