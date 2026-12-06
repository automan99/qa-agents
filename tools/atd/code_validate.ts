/**
 * 生成代码的确定性静态校验（P2-C）。
 *
 * 只做词法/结构检查，不启动 Python 进程：平衡括号与字符串、
 * `@case` 装饰器、危险调用、硬编码凭据、skip 理由、空测试与
 * 恒真断言。真正的 AST 能力留给后续 tree-sitter 适配器。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, normalize, resolve, sep } from 'node:path';

import {
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import { manifestContentHash } from './code_sync.js';
import { SECRET_PATTERNS } from './redaction.js';
import { isWithin } from './security.js';

export interface ValidateCodeOptions {
  runDir: string;
  /** 默认：`<runDir>/artifacts/code-manifest.json`。 */
  manifestPath?: string;
  /** 默认：`<runDir>/workspace/code`。 */
  codeRoot?: string;
  /**
   * 可选的允许导入名单（顶层模块名）。未提供时未知导入只警告；
   * 提供后，不在名单内且不属于已知 stdlib 的导入视为阻断。
   */
  allowedImports?: string[];
  /**
   * 校验通过时是否把清单状态推进到 `validated`；默认 true。
   * 门禁内部的只读复算传 false，避免门禁自己改写被检查的产物。
   */
  updateStatus?: boolean;
}

export interface FileValidationResult {
  path: string;
  hash: string;
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
}

export interface CodeValidationResult {
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  reportPath: string;
  report: Record<string, unknown>;
}

export interface AutomationGateResult {
  gate: 'E-G2';
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
}

const DEFAULT_MANIFEST = join('artifacts', 'code-manifest.json');
const DEFAULT_CODE_ROOT = join('workspace', 'code');
const REPORT_RELATIVE = join('artifacts', 'code-validation-report.json');

/** Python 标准库加工具链里已知安全的基础模块。 */
const KNOWN_IMPORTS = new Set<string>([
  '__future__',
  'abc',
  'argparse',
  'array',
  'ast',
  'asyncio',
  'atexit',
  'base64',
  'binascii',
  'bisect',
  'builtins',
  'calendar',
  'collections',
  'concurrent',
  'configparser',
  'contextlib',
  'copy',
  'csv',
  'dataclasses',
  'datetime',
  'decimal',
  'difflib',
  'email',
  'enum',
  'errno',
  'fnmatch',
  'fractions',
  'functools',
  'getpass',
  'glob',
  'gzip',
  'hashlib',
  'heapq',
  'hmac',
  'html',
  'http',
  'importlib',
  'inspect',
  'io',
  'itertools',
  'json',
  'logging',
  'math',
  'mimetypes',
  'multiprocessing',
  'operator',
  'os',
  'pathlib',
  'pickle',
  'platform',
  'pprint',
  'queue',
  'random',
  're',
  'secrets',
  'select',
  'shutil',
  'signal',
  'socket',
  'sqlite3',
  'ssl',
  'stat',
  'string',
  'struct',
  'subprocess',
  'sys',
  'tarfile',
  'tempfile',
  'textwrap',
  'threading',
  'time',
  'timeit',
  'traceback',
  'types',
  'typing',
  'unittest',
  'urllib',
  'uuid',
  'warnings',
  'weakref',
  'xml',
  'zipfile',
  'pytest',
  'conftest',
]);

const DANGEROUS_CALLS: Array<{ name: string; re: RegExp }> = [
  { name: 'os.system', re: /\bos\s*\.\s*system\s*\(/g },
  { name: 'os.popen', re: /\bos\s*\.\s*popen\s*\(/g },
  { name: 'subprocess.', re: /\bsubprocess\s*\./g },
  { name: 'eval(', re: /(?<![\w.])eval\s*\(/g },
  { name: 'exec(', re: /(?<![\w.])exec\s*\(/g },
  { name: '__import__(', re: /__import__\s*\(/g },
  { name: 'pickle.loads(', re: /\bpickle\s*\.\s*loads\s*\(/g },
  { name: 'shutil.rmtree(', re: /\bshutil\s*\.\s*rmtree\s*\(/g },
  { name: 'ctypes.', re: /\bctypes\s*\./g },
];

/**
 * 只匹配“赋值号右侧直接是 8 个字符以上字符串字面量”的情况，
 * 避免把 `token_ref = "..."` / `secret_refs = [...]` 之类的引用元数据当成秘密。
 */
const CREDENTIAL_ASSIGNMENT_RE =
  /(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token)\s*[:=]\s*(["'])([^"'\n]{8,})\2/gi;

const STUB_RE = /pytest\s*\.\s*skip\s*\(\s*["']stub/;

/** code-manifest artifact 状态只升不降，`verified` 高于 `validated`。 */
export const CODE_STATUS_RANK: Record<string, number> = {
  scaffolded: 0,
  generated: 1,
  validated: 2,
  verified: 3,
};

function advanceArtifactStatus(entry: Record<string, unknown>, target: string): boolean {
  const current = typeof entry['status'] === 'string' ? entry['status'] : '';
  if ((CODE_STATUS_RANK[current] ?? -1) >= (CODE_STATUS_RANK[target] ?? -1)) {
    return false;
  }
  entry['status'] = target;
  return true;
}

/**
 * 校验通过后把清单状态推进到 `validated`，不改变代码文件的 `content_hash`；
 * 清单自身哈希按既有 `manifestContentHash` 口径重算，保持审批链自洽。
 */
function markManifestValidated(
  manifestPath: string,
  manifest: Record<string, unknown>,
): void {
  const artifacts = Array.isArray(manifest['artifacts']) ? manifest['artifacts'] : [];
  let changed = false;
  for (const entry of artifacts) {
    if (isDict(entry) && advanceArtifactStatus(entry, 'validated')) changed = true;
  }
  const nextHash = manifestContentHash(manifest);
  if (!changed && manifest['content_hash'] === nextHash) return;
  manifest['content_hash'] = nextHash;
  writeJsonAtomic(manifestPath, manifest);
}

/** 该用例是否属于高风险：P0/P1 或 HIGH/CRITICAL。 */
export function isHighRiskCase(value: Record<string, unknown>): boolean {
  const priority = typeof value['priority'] === 'string' ? value['priority'] : '';
  const risk = typeof value['risk_level'] === 'string' ? value['risk_level'] : '';
  return (
    priority === 'P0' ||
    priority === 'P1' ||
    risk === 'HIGH' ||
    risk === 'CRITICAL'
  );
}

/** 源码是否为脚手架 stub（`pytest.skip("stub: ...")`）。 */
export function isStubSource(source: string): boolean {
  return STUB_RE.test(source);
}

/* ------------------------------------------------------------------ */
/* 路径与文本辅助                                                       */
/* ------------------------------------------------------------------ */

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 返回 `candidate` 相对 `root` 的路径；越界返回 null。 */
function relativeInside(root: string, candidate: string): string | null {
  const base = resolve(root);
  const target = resolve(candidate);
  if (target === base) return '';
  const prefix = base.endsWith(sep) ? base : base + sep;
  return target.startsWith(prefix) ? target.slice(prefix.length) : null;
}

function resolveArtifactPath(
  codeRoot: string,
  artifactPath: string,
): { path: string | null; display: string } {
  const root = resolve(codeRoot);
  const candidate = isAbsolute(artifactPath)
    ? resolve(artifactPath)
    : resolve(root, artifactPath);
  const relative = relativeInside(root, candidate);
  if (relative === null) return { path: null, display: artifactPath };
  return { path: candidate, display: normalize(relative) || artifactPath };
}

function lineAt(text: string, index: number): number {
  let line = 1;
  const limit = Math.min(index, text.length);
  for (let i = 0; i < limit; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}

function topLevelModule(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  return trimmed.replace(/^\.+/, '').split('.')[0];
}

function indentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4;
    else break;
  }
  return width;
}

function cloneGlobal(re: RegExp): RegExp {
  return re.flags.includes('g') ? new RegExp(re.source, re.flags) : new RegExp(re.source, re.flags + 'g');
}

/* ------------------------------------------------------------------ */
/* Python 词法扫描器                                                    */
/* ------------------------------------------------------------------ */

interface ScanResult {
  /** 与源码等长；字符串/注释内容替换为空格，换行保留。 */
  masked: string;
  blockers: string[];
}

function maskChar(chars: string[], index: number): void {
  if (chars[index] !== '\n') chars[index] = ' ';
}

function scanPython(source: string, displayPath: string): ScanResult {
  const chars = source.split('');
  const blockers: string[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (ch === '#') {
      while (i < source.length && source[i] !== '\n') {
        maskChar(chars, i);
        i += 1;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const triple = source.startsWith(ch.repeat(3), i);
      const quote = triple ? ch.repeat(3) : ch;
      const startLine = lineAt(source, i);
      for (let k = 0; k < quote.length; k += 1) maskChar(chars, i + k);
      i += quote.length;

      let closed = false;
      while (i < source.length) {
        if (source[i] === '\\') {
          maskChar(chars, i);
          i += 1;
          if (i < source.length) {
            maskChar(chars, i);
            i += 1;
          }
          continue;
        }
        if (triple) {
          if (source.startsWith(quote, i)) {
            for (let k = 0; k < 3; k += 1) maskChar(chars, i + k);
            i += 3;
            closed = true;
            break;
          }
          maskChar(chars, i);
          i += 1;
          continue;
        }
        if (source[i] === '\n') {
          blockers.push(`unterminated_string: ${displayPath}:${startLine}`);
          closed = true;
          break;
        }
        if (source[i] === ch) {
          maskChar(chars, i);
          i += 1;
          closed = true;
          break;
        }
        maskChar(chars, i);
        i += 1;
      }
      if (!closed) {
        blockers.push(`unterminated_string: ${displayPath}:${startLine}`);
      }
      continue;
    }

    i += 1;
  }

  return { masked: chars.join(''), blockers };
}

function bracketBlockers(masked: string, displayPath: string): string[] {
  const stack: Array<{ ch: string; line: number }> = [];
  const openers: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const blockers: string[] = [];
  let line = 1;

  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === '\n') {
      line += 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push({ ch, line });
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const top = stack.pop();
      if (!top || top.ch !== openers[ch]) {
        blockers.push(`unbalanced_brackets: ${displayPath}:${line} 意外的 ${ch}`);
      }
    }
  }

  for (const open of stack) {
    blockers.push(`unbalanced_brackets: ${displayPath}:${open.line} 未闭合的 ${open.ch}`);
  }
  return blockers;
}

/* ------------------------------------------------------------------ */
/* 结构规则                                                             */
/* ------------------------------------------------------------------ */

interface PyFunction {
  name: string;
  line: number;
  empty: boolean;
}

function isTrivialBody(body: string[]): boolean {
  const statements = body.map((line) => line.trim()).filter((line) => line !== '');
  if (statements.length === 0) return true;
  return statements.every((line) => /^(pass|\.\.\.)$/.test(line));
}

function isEmptyBody(lines: string[], defIndex: number, indentText: string): boolean {
  const indent = indentWidth(indentText);
  const inline = /def\s+test_[A-Za-z0-9_]*\s*\([^)]*\)\s*:\s*(.*)$/.exec(lines[defIndex]);
  if (inline && inline[1].trim() !== '') {
    return isTrivialBody([inline[1]]);
  }

  const body: string[] = [];
  for (let i = defIndex + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trim() === '') continue;
    if (indentWidth(raw) <= indent) break;
    body.push(raw);
  }
  return isTrivialBody(body);
}

/** 从 `def` 行向上回溯（允许空行/注释行）找到连续的装饰器块。 */
function hasCaseDecorator(lines: string[], defIndex: number): boolean {
  let j = defIndex - 1;
  for (;;) {
    while (j >= 0 && lines[j].trim() === '') j -= 1;
    if (j < 0) return false;

    const trimmed = lines[j].trim();
    if (trimmed.startsWith('@')) {
      if (/^@case\s*\(/.test(trimmed)) return true;
      j -= 1;
      continue;
    }

    // 多行装饰器的尾行，例如 `)` / `],`；回溯到对应的 `@` 起始行。
    if (/^[)\]},]/.test(trimmed) || trimmed.endsWith(')') || trimmed.endsWith(']') || trimmed.endsWith('}')) {
      let k = j;
      while (k >= 0 && lines[k].trim() !== '' && !lines[k].trim().startsWith('@')) {
        k -= 1;
      }
      if (k < 0) return false;
      const start = lines[k].trim();
      if (!start.startsWith('@')) return false;
      if (/^@case\s*\(/.test(start)) return true;
      j = k - 1;
      continue;
    }

    return false;
  }
}

function findTestFunctions(masked: string, displayPath: string): {
  functions: PyFunction[];
  blockers: string[];
} {
  const lines = masked.split('\n');
  const defRe = /^([ \t]*)def\s+(test_[A-Za-z0-9_]*)\s*\(/;
  const functions: PyFunction[] = [];
  const blockers: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const match = defRe.exec(lines[index]);
    if (!match) continue;
    const indentText = match[1];
    const empty = isEmptyBody(lines, index, indentText);
    functions.push({ name: match[2], line: index + 1, empty });
    if (!hasCaseDecorator(lines, index)) {
      blockers.push(`missing_case_decorator: ${displayPath}:${index + 1}`);
    }
    if (empty) {
      blockers.push(`empty_test: ${displayPath}:${index + 1} ${match[2]}`);
    }
  }

  if (functions.length === 0) {
    blockers.push(`no_test_functions: ${displayPath}`);
  }
  return { functions, blockers };
}

function dangerousCallBlockers(masked: string, displayPath: string): string[] {
  const blockers: string[] = [];
  for (const { name, re } of DANGEROUS_CALLS) {
    for (const match of masked.matchAll(cloneGlobal(re))) {
      blockers.push(
        `dangerous_call: ${displayPath}:${lineAt(masked, match.index ?? 0)} ${name}`,
      );
    }
  }
  return blockers;
}

function secretBlockers(source: string, displayPath: string): string[] {
  const blockers: string[] = [];
  for (const [name, pattern] of SECRET_PATTERNS) {
    // `credential_assignment` 的 `\S+` 过于宽泛，会误伤引用元数据；
    // 这里用下面更保守的“引号字面量”规则替代。
    if (name === 'credential_assignment') continue;
    for (const match of source.matchAll(cloneGlobal(pattern))) {
      blockers.push(
        `hardcoded_credential: ${displayPath}:${lineAt(source, match.index ?? 0)} ${name}`,
      );
    }
  }
  for (const match of source.matchAll(cloneGlobal(CREDENTIAL_ASSIGNMENT_RE))) {
    blockers.push(
      `hardcoded_credential: ${displayPath}:${lineAt(source, match.index ?? 0)} ${String(
        match[1],
      ).toLowerCase()}`,
    );
  }
  return blockers;
}

function skipBlockers(source: string, masked: string, displayPath: string): string[] {
  const blockers: string[] = [];
  for (const match of masked.matchAll(/pytest\s*\.\s*skip\s*\(/g)) {
    const start = (match.index ?? 0) + match[0].length;
    const arg = /^\s*(["'])([^"'\n]*)\1/.exec(source.slice(start));
    if (!arg || arg[2].length === 0) {
      blockers.push(`skip_without_reason: ${displayPath}:${lineAt(masked, match.index ?? 0)}`);
    }
  }
  return blockers;
}

function trivialAssertBlockers(masked: string, displayPath: string): string[] {
  const blockers: string[] = [];
  const literal = /^\s*assert\s+(True|False|1)\s*$/;
  const selfCompare = /^\s*assert\s+([A-Za-z_][A-Za-z0-9_.]*|\d+)\s*(==|is)\s*\1\s*$/;
  const lines = masked.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (literal.test(lines[index]) || selfCompare.test(lines[index])) {
      blockers.push(`trivial_assert: ${displayPath}:${index + 1}`);
    }
  }
  return blockers;
}

function importChecks(
  masked: string,
  displayPath: string,
  allowedImports: Set<string> | null,
  blockers: string[],
  warnings: string[],
): void {
  const lines = masked.split('\n');
  const seen = new Set<string>();

  const check = (moduleName: string, line: number): void => {
    const top = topLevelModule(moduleName);
    if (!top || seen.has(top)) return;
    seen.add(top);
    if (KNOWN_IMPORTS.has(top)) return;
    if (allowedImports && allowedImports.has(top)) return;
    if (allowedImports) {
      blockers.push(`disallowed_import: ${displayPath}:${line} ${top}`);
    } else {
      warnings.push(`unknown_import: ${displayPath}:${line} ${top}`);
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const plain = /^\s*import\s+(.+)$/.exec(lines[index]);
    if (plain) {
      for (const part of plain[1].split(',')) {
        const candidate = part.trim().split(/\s+as\s+/)[0]?.trim();
        if (candidate) check(candidate, index + 1);
      }
      continue;
    }
    const from = /^\s*from\s+([A-Za-z_][\w.]*|\.+[\w.]*)\s+import\b/.exec(lines[index]);
    if (from) {
      if (from[1].startsWith('.')) continue;
      check(from[1], index + 1);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 单文件校验                                                           */
/* ------------------------------------------------------------------ */

interface ManifestArtifact {
  path: string;
  contentHash: string;
}

function normalizeManifestArtifacts(
  manifest: Record<string, unknown>,
  manifestDisplay: string,
): { artifacts: ManifestArtifact[]; blockers: string[] } {
  const blockers: string[] = [];
  const raw = manifest['artifacts'];
  if (!Array.isArray(raw)) {
    return {
      artifacts: [],
      blockers: [`invalid_manifest: ${manifestDisplay}: artifacts 必须是数组`],
    };
  }

  const artifacts: ManifestArtifact[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const entry = raw[index];
    if (!isDict(entry) || typeof entry['path'] !== 'string' || entry['path'].trim() === '') {
      blockers.push(`invalid_manifest_artifact: ${manifestDisplay}:${index}`);
      continue;
    }
    const contentHash = entry['content_hash'];
    if (typeof contentHash !== 'string' || contentHash.trim() === '') {
      blockers.push(`invalid_manifest_artifact: ${manifestDisplay}:${index} 缺少 content_hash`);
      continue;
    }
    artifacts.push({ path: entry['path'], contentHash });
  }

  artifacts.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { artifacts, blockers };
}

function validateFile(
  codeRoot: string,
  artifact: ManifestArtifact,
  allowedImports: Set<string> | null,
): FileValidationResult {
  const resolved = resolveArtifactPath(codeRoot, artifact.path);
  const displayPath = resolved.display;
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!resolved.path) {
    blockers.push(`path_outside_code_root: ${artifact.path}`);
    return {
      path: displayPath,
      hash: artifact.contentHash,
      status: 'fail',
      blockers: unique(blockers),
      warnings: unique(warnings),
    };
  }

  if (!existsSync(resolved.path) || !statSync(resolved.path).isFile()) {
    blockers.push(`missing_file: ${displayPath}`);
    return {
      path: displayPath,
      hash: artifact.contentHash,
      status: 'fail',
      blockers: unique(blockers),
      warnings: unique(warnings),
    };
  }

  const actualHash = sha256File(resolved.path);
  if (actualHash !== artifact.contentHash) {
    blockers.push(
      `hash_mismatch: ${displayPath} 期望 ${artifact.contentHash} 实际 ${actualHash}`,
    );
  }

  if (!displayPath.endsWith('.py')) {
    warnings.push(`non_python_file: ${displayPath}`);
    return {
      path: displayPath,
      hash: actualHash,
      status: blockers.length > 0 ? 'fail' : 'pass',
      blockers: unique(blockers),
      warnings: unique(warnings),
    };
  }

  let source: string;
  try {
    source = readFileSync(resolved.path, 'utf8');
  } catch (error) {
    blockers.push(`unreadable_file: ${displayPath}: ${messageOf(error)}`);
    return {
      path: displayPath,
      hash: actualHash,
      status: 'fail',
      blockers: unique(blockers),
      warnings: unique(warnings),
    };
  }

  const scan = scanPython(source, displayPath);
  blockers.push(...scan.blockers);
  blockers.push(...bracketBlockers(scan.masked, displayPath));

  if (/^test_.*\.py$/.test(basename(displayPath))) {
    blockers.push(...findTestFunctions(scan.masked, displayPath).blockers);
  }
  if (basename(displayPath) === 'conftest.py' && !/\bdef\s+case\s*\(/.test(scan.masked)) {
    blockers.push(`missing_case_definition: ${displayPath}`);
  }

  blockers.push(...dangerousCallBlockers(scan.masked, displayPath));
  blockers.push(...secretBlockers(source, displayPath));
  blockers.push(...skipBlockers(source, scan.masked, displayPath));
  blockers.push(...trivialAssertBlockers(scan.masked, displayPath));
  importChecks(scan.masked, displayPath, allowedImports, blockers, warnings);

  const finalBlockers = unique(blockers);
  return {
    path: displayPath,
    hash: actualHash,
    status: finalBlockers.length > 0 ? 'fail' : 'pass',
    blockers: finalBlockers,
    warnings: unique(warnings),
  };
}

/* ------------------------------------------------------------------ */
/* 报告与入口                                                           */
/* ------------------------------------------------------------------ */

function readRunMeta(runDir: string): { projectId: string; taskId: string } {
  try {
    const run = loadJson(join(runDir, 'run.json'));
    const projectId =
      typeof run['project_id'] === 'string' && run['project_id'] ? run['project_id'] : 'unknown';
    const taskId =
      typeof run['task_id'] === 'string' && run['task_id'] ? run['task_id'] : 'unknown';
    return { projectId, taskId };
  } catch {
    return { projectId: 'unknown', taskId: 'unknown' };
  }
}

export function validateCode(options: ValidateCodeOptions): CodeValidationResult {
  const runDir = resolve(options.runDir);
  const manifestPath = options.manifestPath
    ? resolve(runDir, options.manifestPath)
    : join(runDir, DEFAULT_MANIFEST);
  let codeRoot = options.codeRoot
    ? resolve(runDir, options.codeRoot)
    : join(runDir, DEFAULT_CODE_ROOT);
  const reportPath = join(runDir, REPORT_RELATIVE);

  const blockers: string[] = [];
  const warnings: string[] = [];
  const files: FileValidationResult[] = [];
  const allowedImports = options.allowedImports
    ? new Set(options.allowedImports.map((name) => name.trim()).filter(Boolean))
    : null;

  const manifestDisplay = relativeInside(runDir, manifestPath) ?? manifestPath;
  let loadedManifest: Record<string, unknown> | null = null;
  if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
    blockers.push(`missing_manifest: ${manifestDisplay}`);
  } else {
    try {
      loadedManifest = loadJson(manifestPath);
      const manifest = loadedManifest;
      if (
        !options.codeRoot &&
        typeof manifest['code_root'] === 'string' &&
        manifest['code_root'].trim() !== ''
      ) {
        codeRoot = resolve(runDir, manifest['code_root']);
      }
      const codeRootEscapesRun = !isWithin(runDir, codeRoot);
      if (codeRootEscapesRun) {
        blockers.push(`code_root_outside_run: ${codeRoot}`);
      }
      const normalized = normalizeManifestArtifacts(manifest, manifestDisplay);
      blockers.push(...normalized.blockers);
      if (!codeRootEscapesRun) {
        for (const artifact of normalized.artifacts) {
          files.push(validateFile(codeRoot, artifact, allowedImports));
        }
      }
    } catch (error) {
      blockers.push(`invalid_manifest: ${manifestDisplay}: ${messageOf(error)}`);
    }
  }

  const sortedFiles = [...files].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const allBlockers = unique([
    ...blockers,
    ...sortedFiles.flatMap((file) => file.blockers),
  ]);
  const allWarnings = unique([
    ...warnings,
    ...sortedFiles.flatMap((file) => file.warnings),
  ]);
  const status: 'pass' | 'fail' = allBlockers.length > 0 ? 'fail' : 'pass';
  if (status === 'pass' && options.updateStatus !== false && loadedManifest !== null) {
    markManifestValidated(manifestPath, loadedManifest);
  }
  const { projectId, taskId } = readRunMeta(runDir);

  const coreHash = sha256Text(
    canonicalJson({ blockers: allBlockers, warnings: allWarnings, files: sortedFiles }),
  );
  const coreHex = coreHash.slice('sha256:'.length);
  const report: Record<string, unknown> = {
    artifact_id: `CVR-${coreHex.slice(0, 12)}`,
    artifact_type: 'code_validation_report',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: [{ artifact: 'code-manifest.json' }],
    created_by: 'atd-tool-plane',
    created_at: utcNow(),
    version: 1,
    status,
    quality_status: status === 'pass' ? 'passed' : 'failed',
    blockers: allBlockers,
    warnings: allWarnings,
    files: sortedFiles,
  };
  const hashable: Record<string, unknown> = { ...report };
  delete hashable['content_hash'];
  delete hashable['created_at'];
  report['content_hash'] = sha256Text(canonicalJson(hashable));

  writeJsonAtomic(reportPath, report);

  return { status, blockers: allBlockers, warnings: allWarnings, reportPath, report };
}

/* ------------------------------------------------------------------ */
/* E-G2                                                                 */
/* ------------------------------------------------------------------ */

interface RiskCase {
  caseId: string;
  highRisk: boolean;
}

function loadRiskCases(runDir: string, warnings: string[]): RiskCase[] {
  const path = join(runDir, 'artifacts', 'test-case-ir.json');
  if (!existsSync(path)) {
    warnings.push('missing_test_case_ir');
    return [];
  }
  try {
    const data = loadJson(path);
    const cases = Array.isArray(data['test_cases']) ? data['test_cases'] : [];
    const result: RiskCase[] = [];
    for (const item of cases) {
      if (!isDict(item) || typeof item['case_id'] !== 'string' || !item['case_id']) continue;
      result.push({ caseId: item['case_id'], highRisk: isHighRiskCase(item) });
    }
    return result;
  } catch (error) {
    warnings.push(`invalid_test_case_ir: ${messageOf(error)}`);
    return [];
  }
}

interface CaseFileMap {
  codeRoot: string;
  files: Map<string, string[]>;
}

function collectCaseFiles(
  runDir: string,
  defaultCodeRoot: string,
  warnings: string[],
): CaseFileMap {
  let codeRoot = defaultCodeRoot;
  const files = new Map<string, string[]>();

  const add = (caseId: string, artifact: unknown): void => {
    if (typeof artifact !== 'string' || artifact.trim() === '') return;
    const list = files.get(caseId) ?? [];
    if (!list.includes(artifact)) list.push(artifact);
    files.set(caseId, list);
  };

  const planPath = join(runDir, 'artifacts', 'automation-plan-ir.json');
  if (existsSync(planPath)) {
    try {
      const plan = loadJson(planPath);
      if (typeof plan['code_root'] === 'string' && plan['code_root'].trim() !== '') {
        codeRoot = resolve(runDir, plan['code_root']);
      }
      const items = Array.isArray(plan['items']) ? plan['items'] : [];
      for (const item of items) {
        if (!isDict(item) || typeof item['case_id'] !== 'string') continue;
        add(item['case_id'], item['code_artifact']);
      }
    } catch (error) {
      warnings.push(`invalid_automation_plan: ${messageOf(error)}`);
    }
  }

  // 兼容没有 automation-plan-ir 的 run：从 code-manifest 的 source_case_ids 反查。
  const manifestPath = join(runDir, DEFAULT_MANIFEST);
  if (existsSync(manifestPath)) {
    try {
      const manifest = loadJson(manifestPath);
      if (
        codeRoot === defaultCodeRoot &&
        typeof manifest['code_root'] === 'string' &&
        manifest['code_root'].trim() !== ''
      ) {
        codeRoot = resolve(runDir, manifest['code_root']);
      }
      const artifacts = Array.isArray(manifest['artifacts']) ? manifest['artifacts'] : [];
      for (const artifact of artifacts) {
        if (!isDict(artifact) || typeof artifact['path'] !== 'string') continue;
        const sourceCaseIds = Array.isArray(artifact['source_case_ids'])
          ? artifact['source_case_ids']
          : [];
        for (const caseId of sourceCaseIds) {
          if (typeof caseId === 'string') add(caseId, artifact['path']);
        }
      }
    } catch {
      // 校验报告已经记录了清单问题，这里不重复告警。
    }
  }

  return { codeRoot, files };
}

export function checkAutomationCodeGate(runDir: string): AutomationGateResult {
  const resolvedRunDir = resolve(runDir);
  // 门禁是只读判定：静态校验不推进 manifest 状态，避免门禁改写被检查产物。
  const validation = validateCode({ runDir: resolvedRunDir, updateStatus: false });
  const blockers = [...validation.blockers];
  const warnings = [...validation.warnings];
  const defaultCodeRoot = join(resolvedRunDir, DEFAULT_CODE_ROOT);

  const cases = loadRiskCases(resolvedRunDir, warnings);
  const map = collectCaseFiles(resolvedRunDir, defaultCodeRoot, warnings);

  for (const testCase of cases) {
    const planned = map.files.get(testCase.caseId) ?? [];
    if (planned.length === 0) {
      warnings.push(`no_code_for_case: ${testCase.caseId}`);
      continue;
    }
    for (const artifact of planned) {
      const resolved = resolveArtifactPath(map.codeRoot, artifact);
      if (!resolved.path) {
        warnings.push(`path_outside_code_root: ${artifact}`);
        continue;
      }
      if (!existsSync(resolved.path) || !statSync(resolved.path).isFile()) {
        warnings.push(`missing_code_for_case: ${testCase.caseId}: ${resolved.display}`);
        continue;
      }
      let source: string;
      try {
        source = readFileSync(resolved.path, 'utf8');
      } catch (error) {
        warnings.push(`unreadable_code_for_case: ${testCase.caseId}: ${messageOf(error)}`);
        continue;
      }
      if (!isStubSource(source)) continue;
      if (testCase.highRisk) {
        blockers.push(`high_risk_stub: ${testCase.caseId}`);
      } else {
        warnings.push(`low_priority_stub: ${testCase.caseId}`);
      }
    }
  }

  const finalBlockers = unique(blockers);
  return {
    gate: 'E-G2',
    status: finalBlockers.length > 0 ? 'fail' : 'pass',
    blockers: finalBlockers,
    warnings: unique(warnings),
    checked_at: utcNow(),
  };
}
