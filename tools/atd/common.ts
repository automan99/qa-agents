/** ATD 工具平面共用的确定性辅助函数（TypeScript 版）。 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Python 的 ValueError 在 JS 中没有对应类型，用带 name 的 Error 表达。 */
export class ValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

/** 记录“此处原本是 Python float”的不可枚举 Symbol。 */
export const PY_FLOATS = Symbol('atd.pyFloats');
const PY_FLOAT_BOX = Symbol('atd.pyFloatBox');

type FloatMarked = { [PY_FLOATS]?: Set<string | number> };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 与 Python 的 `or ""` 等价的真值判断。 */
function isPyTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return true;
}

/* ------------------------------------------------------------------ */
/* JSON 解析（保留整数与浮点区别）                                      */
/* ------------------------------------------------------------------ */

interface ParsedValue {
  value: unknown;
  isFloat: boolean;
}

class JsonParser {
  private pos = 0;

  constructor(private readonly text: string) {}

  parseValue(): ParsedValue {
    this.skipWhitespace();
    if (this.pos >= this.text.length) {
      throw new SyntaxError('JSON 解析失败：意外的输入结尾');
    }
    const ch = this.text[this.pos];
    if (ch === '{') return this.parseObject();
    if (ch === '[') return this.parseArray();
    if (ch === '"') {
      return { value: this.parseString(), isFloat: false };
    }
    if (ch === 't') {
      this.expectLiteral('true');
      return { value: true, isFloat: false };
    }
    if (ch === 'f') {
      this.expectLiteral('false');
      return { value: false, isFloat: false };
    }
    if (ch === 'n') {
      this.expectLiteral('null');
      return { value: null, isFloat: false };
    }
    return this.parseNumber();
  }

  private parseObject(): ParsedValue {
    this.pos += 1; // {
    const result: Record<string, unknown> = {};
    this.skipWhitespace();
    if (this.text[this.pos] === '}') {
      this.pos += 1;
      return { value: result, isFloat: false };
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.pos] !== '"') {
        throw new SyntaxError('JSON 解析失败：对象键必须是字符串');
      }
      const key = this.parseString();
      this.skipWhitespace();
      if (this.text[this.pos] !== ':') {
        throw new SyntaxError('JSON 解析失败：缺少冒号');
      }
      this.pos += 1;
      const child = this.parseValue();
      result[key] = child.value;
      if (child.isFloat) markFloat(result, key);
      this.skipWhitespace();
      const next = this.text[this.pos];
      if (next === ',') {
        this.pos += 1;
        continue;
      }
      if (next === '}') {
        this.pos += 1;
        break;
      }
      throw new SyntaxError('JSON 解析失败：对象未正确结束');
    }
    return { value: result, isFloat: false };
  }

  private parseArray(): ParsedValue {
    this.pos += 1; // [
    const result: unknown[] = [];
    this.skipWhitespace();
    if (this.text[this.pos] === ']') {
      this.pos += 1;
      return { value: result, isFloat: false };
    }
    for (;;) {
      const child = this.parseValue();
      const index = result.length;
      result.push(child.value);
      if (child.isFloat) markFloat(result, index);
      this.skipWhitespace();
      const next = this.text[this.pos];
      if (next === ',') {
        this.pos += 1;
        continue;
      }
      if (next === ']') {
        this.pos += 1;
        break;
      }
      throw new SyntaxError('JSON 解析失败：数组未正确结束');
    }
    return { value: result, isFloat: false };
  }

  private parseString(): string {
    const start = this.pos;
    this.pos += 1; // opening quote
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === '\\') {
        this.pos += 2;
        continue;
      }
      if (ch === '"') {
        this.pos += 1;
        const token = this.text.slice(start, this.pos);
        return JSON.parse(token) as string;
      }
      this.pos += 1;
    }
    throw new SyntaxError('JSON 解析失败：字符串未闭合');
  }

  private parseNumber(): ParsedValue {
    const re = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    re.lastIndex = this.pos;
    const match = re.exec(this.text);
    if (!match || match.index !== this.pos) {
      throw new SyntaxError('JSON 解析失败：无法识别的值');
    }
    const token = match[0];
    this.pos += token.length;
    const isFloat = token.includes('.') || token.includes('e') || token.includes('E');
    return { value: Number(token), isFloat };
  }

  private expectLiteral(literal: string): void {
    if (this.text.slice(this.pos, this.pos + literal.length) !== literal) {
      throw new SyntaxError('JSON 解析失败：无法识别的字面量');
    }
    this.pos += literal.length;
  }

  skipWhitespace(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        this.pos += 1;
      } else {
        break;
      }
    }
  }

  get position(): number {
    return this.pos;
  }
}

function markFloat(container: object, key: string | number): void {
  const marked = container as FloatMarked;
  let marks = marked[PY_FLOATS];
  if (!marks) {
    marks = new Set<string | number>();
    Object.defineProperty(container, PY_FLOATS, {
      value: marks,
      enumerable: false,
      configurable: true,
      writable: false,
    });
  }
  marks.add(key);
}

/** 自写 JSON 解析器：普通整数是 `number`，浮点数在所属容器上打标记。 */
export function parseJson(text: string): unknown {
  const parser = new JsonParser(text);
  const parsed = parser.parseValue();
  parser.skipWhitespace();
  if (parser.position !== text.length) {
    throw new SyntaxError('JSON 解析失败：多余的内容');
  }
  return parsed.value;
}

/** 显式构造一个“整数值 Python float”，序列化时输出为 `1.0`。 */
export function pyFloat(value: number): number {
  const boxed = new Number(value);
  Object.defineProperty(boxed, PY_FLOAT_BOX, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return boxed as unknown as number;
}

function isPyFloatBox(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    value instanceof Number &&
    (value as { [PY_FLOAT_BOX]?: boolean })[PY_FLOAT_BOX] === true
  );
}

/** 判断容器中某个键/下标在 Python 语义下是否为 float。 */
export function isPyFloatAt(container: unknown, key: string | number): boolean {
  if (typeof container !== 'object' || container === null) return false;
  const marks = (container as FloatMarked)[PY_FLOATS];
  if (marks?.has(key)) return true;
  const value = (container as Record<string | number, unknown>)[key];
  return isPyFloatBox(value);
}

function copyFloatMarks(source: object, target: object): void {
  const marks = (source as FloatMarked)[PY_FLOATS];
  if (!marks || marks.size === 0) return;
  const copied = new Set(marks);
  Object.defineProperty(target, PY_FLOATS, {
    value: copied,
    enumerable: false,
    configurable: true,
    writable: false,
  });
}

/** 深拷贝并保留数字种类标记，供 `payloadOf` 使用。 */
export function deepCopyPreservingNumbers<T>(value: T): T {
  if (isPyFloatBox(value)) {
    return pyFloat(Number(value)) as unknown as T;
  }
  if (Array.isArray(value)) {
    const out = value.map((item) => deepCopyPreservingNumbers(item));
    copyFloatMarks(value, out);
    return out as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      out[key] = deepCopyPreservingNumbers(value[key]);
    }
    copyFloatMarks(value, out);
    return out as unknown as T;
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* Python 风格的 repr / 浮点格式化                                      */
/* ------------------------------------------------------------------ */

/** 近似 Python `repr(float)` 的格式化。 */
export function pyFloatRepr(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return 'Infinity';
  if (value === -Infinity) return '-Infinity';
  if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';

  const [mantissa, exponentText] = value.toExponential().split('e');
  const negative = mantissa.startsWith('-');
  const unsigned = negative ? mantissa.slice(1) : mantissa;
  const digits = unsigned.replace('.', '');
  const exponent = Number(exponentText);

  let result: string;
  if (exponent >= -4 && exponent < 16) {
    if (exponent >= 0) {
      if (digits.length <= exponent + 1) {
        result = digits + '0'.repeat(exponent + 1 - digits.length) + '.0';
      } else {
        result = digits.slice(0, exponent + 1) + '.' + digits.slice(exponent + 1);
      }
    } else {
      result = '0.' + '0'.repeat(-exponent - 1) + digits;
    }
  } else {
    const head = digits[0];
    const tail = digits.slice(1);
    const sign = exponent >= 0 ? '+' : '-';
    const expDigits = String(Math.abs(exponent)).padStart(2, '0');
    result = head + (tail ? '.' + tail : '') + 'e' + sign + expDigits;
  }
  return negative ? '-' + result : result;
}

/** Python `repr(str)` 风格（用于错误消息里的 `!r`）。 */
function pyStringRepr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\') out += '\\\\';
    else if (ch === quote) out += '\\' + quote;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) {
      out += '\\x' + code.toString(16).padStart(2, '0');
    } else {
      out += ch;
    }
  }
  return out + quote;
}

/** 近似 Python `repr()`。 */
export function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'string') return pyStringRepr(value);
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : pyFloatRepr(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => pyRepr(item)).join(', ') + ']';
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).map(
      ([key, item]) => pyStringRepr(key) + ': ' + pyRepr(item),
    );
    return '{' + entries.join(', ') + '}';
  }
  return String(value);
}

/* ------------------------------------------------------------------ */
/* 序列化                                                              */
/* ------------------------------------------------------------------ */

export interface JsonDumpOptions {
  indent?: number;
  sortKeys?: boolean;
  default?: (value: unknown) => unknown;
}

interface DumpConfig {
  indent?: number;
  sortKeys: boolean;
  compact: boolean;
  default?: (value: unknown) => unknown;
}

const SHORT_ESCAPES: Record<string, string> = {
  '"': '\\"',
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f',
};

function escapeJsonString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const short = SHORT_ESCAPES[ch];
    if (short) {
      out += short;
    } else {
      const code = ch.codePointAt(0) ?? 0;
      if (code < 0x20) {
        out += '\\u' + code.toString(16).padStart(4, '0');
      } else {
        out += ch;
      }
    }
  }
  return out + '"';
}

function serializeNumber(value: number, asFloat: boolean): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return 'Infinity';
  if (value === -Infinity) return '-Infinity';
  if (asFloat || !Number.isInteger(value)) return pyFloatRepr(value);
  return String(value);
}

function pad(level: number): string {
  return '  '.repeat(level);
}

function dumpValue(value: unknown, config: DumpConfig, level: number): string {
  if (isPyFloatBox(value)) {
    return serializeNumber(Number(value), true);
  }
  if (value === null) return 'null';
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    if (config.default) return dumpValue(config.default(value), config, level);
    throw new TypeError('Object of type is not JSON serializable');
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return serializeNumber(value, !Number.isInteger(value));
  }
  if (typeof value === 'string') return escapeJsonString(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const rendered = value.map((item, index) => {
      const asFloat = isPyFloatAt(value, index);
      return renderAt(item, config, level + 1, asFloat);
    });
    if (config.indent === undefined) {
      return '[' + rendered.join(config.compact ? ',' : ', ') + ']';
    }
    const childPad = pad(level + 1);
    return '[\n' + rendered.map((item) => childPad + item).join(',\n') +
      '\n' + pad(level) + ']';
  }
  if (isPlainObject(value)) {
    let keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    if (config.sortKeys) {
      keys = [...keys].sort();
    }
    const rendered = keys.map((key) => {
      const asFloat = isPyFloatAt(value, key);
      return (
        escapeJsonString(key) +
        (config.compact ? ':' : ': ') +
        renderAt(value[key], config, level + 1, asFloat)
      );
    });
    if (config.indent === undefined) {
      return '{' + rendered.join(config.compact ? ',' : ', ') + '}';
    }
    const childPad = pad(level + 1);
    return '{\n' + rendered.map((item) => childPad + item).join(',\n') +
      '\n' + pad(level) + '}';
  }
  if (config.default) {
    return dumpValue(config.default(value), config, level);
  }
  throw new TypeError('Object of type is not JSON serializable');
}

function renderAt(
  value: unknown,
  config: DumpConfig,
  level: number,
  asFloat: boolean,
): string {
  if (asFloat && typeof value === 'number') {
    return serializeNumber(value, true);
  }
  return dumpValue(value, config, level);
}

/** 等价 `json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))`。 */
export function canonicalJson(
  value: unknown,
  options: { default?: (value: unknown) => unknown } = {},
): string {
  return dumpValue(
    value,
    { sortKeys: true, compact: true, default: options.default },
    0,
  );
}

/** 等价 `json.dumps(value, ensure_ascii=False, indent=..., sort_keys=...)`。 */
export function pyJsonDumps(value: unknown, options: JsonDumpOptions = {}): string {
  return dumpValue(
    value,
    {
      indent: options.indent,
      sortKeys: options.sortKeys ?? false,
      compact: false,
      default: options.default,
    },
    0,
  );
}

/* ------------------------------------------------------------------ */
/* 文件与哈希                                                          */
/* ------------------------------------------------------------------ */

function readTextFile(path: string): string {
  const buffer = readFileSync(path);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return decoder.decode(buffer);
}

/** 仓库根：优先 `ATD_REPO_ROOT`，否则向上查找同时包含 versions.lock 与 schemas 的目录。 */
export function repoRoot(): string {
  const configured = process.env.ATD_REPO_ROOT;
  if (configured) return resolve(configured);
  const start = dirname(fileURLToPath(import.meta.url));
  let current = start;
  for (;;) {
    if (
      existsSync(join(current, 'versions.lock')) &&
      existsSync(join(current, 'schemas'))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return resolve(start, '..', '..');
}

export function loadJson(path: string): Record<string, unknown> {
  const data = parseJson(readTextFile(path));
  if (!isPlainObject(data)) {
    throw new ValueError(`应为 JSON 对象：${path}`);
  }
  return data;
}

function tempPath(path: string): string {
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return join(dirname(path), `.${basename(path)}.${suffix}.tmp`);
}

export function writeJsonAtomic(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = tempPath(path);
  try {
    writeFileSync(tmp, pyJsonDumps(data, { indent: 2 }) + '\n', 'utf8');
    renameSync(tmp, path);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* 忽略清理失败 */
    }
  }
}

export function writeTextAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = tempPath(path);
  try {
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, path);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* 忽略清理失败 */
    }
  }
}

export function sha256File(path: string): string {
  const digest = createHash('sha256');
  digest.update(readFileSync(path));
  return 'sha256:' + digest.digest('hex');
}

export function sha256Text(text: string): string {
  return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex');
}

export function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SLUG_RE = /[^A-Za-z0-9_-]+/g;

export function validateIdentifier(value: string, kind = 'identifier'): string {
  if (
    typeof value !== 'string' ||
    !IDENTIFIER_RE.test(value) ||
    value.includes('..')
  ) {
    throw new ValueError(`无效的 ${kind}：${pyRepr(value)}`);
  }
  return value;
}

export function slugifyIdentifier(value: unknown, fallback = 'unassigned'): string {
  const source = isPyTruthy(value) ? String(value) : '';
  const slug = source.replace(SLUG_RE, '-').replace(/^-+/, '').replace(/-+$/, '');
  return slug || fallback;
}

/* 供其它模块使用的、避免重复实现的工具函数。 */
export function isDict(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

export function pyStr(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'string') return value;
  return String(value);
}

export function sleepSync(milliseconds: number): void {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, milliseconds);
}

/* 兼容 Python 的 open('w') 语义，仅供需要直接写入的模块使用。 */
export function writeTextFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, 'utf8');
}

export { closeSync, openSync, writeSync };
