/** 从 ``methods/<group>/<id>/METHOD.md`` 生成机器可读的方法目录（TypeScript 版）。 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { pyJsonDumps, pyRepr, repoRoot, ValueError } from './common.js';

export const METHOD_FILE = 'METHOD.md';
export const MANIFEST_FILE = 'manifest.yaml';
export const DEFAULT_VERSION = '2.0';
export const DEFAULT_ORDER = 1_000_000_000;
export const REQUIRED_FIELDS = ['id', 'name', 'group', 'description', 'guidance'];
export const METHOD_KINDS = new Set(['method', 'guide']);
export const DEFAULT_ROOT = join(repoRoot(), 'methods');

type JsonObject = Record<string, unknown>;

export class MethodCatalogError extends ValueError {
  constructor(message: string) {
    super(message);
    this.name = 'MethodCatalogError';
  }
}

function splitLines(text: string): string[] {
  return text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
}

function splitFrontmatter(text: string, path: string): [JsonObject, string] {
  const lines = splitLines(text);
  if (lines.length === 0 || lines[0].trim() !== '---') {
    throw new MethodCatalogError(`${path}：缺少 YAML frontmatter`);
  }
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      end = index;
      break;
    }
  }
  if (end === -1) {
    throw new MethodCatalogError(`${path}：frontmatter 未闭合`);
  }
  let data: unknown;
  try {
    data = parseYaml(lines.slice(1, end).join('\n'));
  } catch (error) {
    throw new MethodCatalogError(
      `${path}：frontmatter 不是合法 YAML：${String(error)}`,
    );
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new MethodCatalogError(`${path}：frontmatter 必须是 YAML 映射`);
  }
  return [
    data as JsonObject,
    lines.slice(end + 1).join('\n').replace(/^\n+|\n+$/g, ''),
  ];
}

function stringList(value: unknown, field: string, path: string): string[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new MethodCatalogError(`${path}：${field} 必须是字符串数组`);
  }
  return [...(value as string[])];
}

function methodFromSource(path: string, group: string): JsonObject | null {
  const [data] = splitFrontmatter(readFileSync(path, 'utf8'), path);
  const kind = 'kind' in data ? data['kind'] : 'method';
  if (!METHOD_KINDS.has(String(kind))) {
    throw new MethodCatalogError(`${path}：kind 只能是 ['guide', 'method']`);
  }
  if (kind === 'guide') return null;

  const missing = REQUIRED_FIELDS.filter((field) => !data[field]);
  if (missing.length > 0) {
    throw new MethodCatalogError(`${path}：缺少字段 ${missing.join(', ')}`);
  }
  for (const field of REQUIRED_FIELDS) {
    if (typeof data[field] !== 'string') {
      throw new MethodCatalogError(`${path}：${field} 必须是字符串`);
    }
  }
  if (data['group'] !== group) {
    throw new MethodCatalogError(
      `${path}：group=${pyRepr(data['group'])} 与目录 ${pyRepr(group)} 不一致`,
    );
  }
  if (data['id'] !== basename(dirname(path))) {
    throw new MethodCatalogError(
      `${path}：id=${pyRepr(data['id'])} 与目录名 ${pyRepr(basename(dirname(path)))} 不一致`,
    );
  }

  const status = 'status' in data ? data['status'] : 'active';
  if (typeof status !== 'string' || status.length === 0) {
    throw new MethodCatalogError(`${path}：status 必须是非空字符串`);
  }

  const order = 'order' in data ? data['order'] : DEFAULT_ORDER;
  if (typeof order !== 'number' || !Number.isInteger(order)) {
    throw new MethodCatalogError(`${path}：order 必须是整数`);
  }

  return {
    id: data['id'],
    name: data['name'],
    group: data['group'],
    description: data['description'],
    guidance: data['guidance'],
    signals: stringList(data['signals'], 'signals', path),
    requires_info: stringList(data['requires_info'], 'requires_info', path),
    status,
    _order: order,
  };
}

function manifestVersion(root: string): string {
  const path = join(root, MANIFEST_FILE);
  if (!existsSync(path)) return DEFAULT_VERSION;
  let data: unknown;
  try {
    data = parseYaml(readFileSync(path, 'utf8')) ?? {};
  } catch (error) {
    throw new MethodCatalogError(`${path}：不是合法 YAML：${String(error)}`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    data = {};
  }
  const record = data as JsonObject;
  const version = 'catalog_version' in record
    ? record['catalog_version']
    : DEFAULT_VERSION;
  if (typeof version !== 'string' || version.length === 0) {
    throw new MethodCatalogError(`${path}：catalog_version 必须是非空字符串`);
  }
  return version;
}

function methodSources(root: string): JsonObject[] {
  const methods: JsonObject[] = [];
  const seen = new Map<string, string>();
  const groupDirs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
  for (const group of groupDirs) {
    const groupPath = join(root, group);
    const methodDirs = readdirSync(groupPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const methodDir of methodDirs) {
      const path = join(groupPath, methodDir, METHOD_FILE);
      if (!existsSync(path) || !statSync(path).isFile()) continue;
      const method = methodFromSource(path, group);
      if (method === null) continue;
      const methodId = String(method['id']);
      if (seen.has(methodId)) {
        throw new MethodCatalogError(
          `${path}：方法 ID ${pyRepr(methodId)} 重复` +
            `（已定义于 ${seen.get(methodId)}）`,
        );
      }
      seen.set(methodId, path);
      methods.push(method);
    }
  }
  methods.sort((left, right) => {
    const orderDiff = Number(left['_order']) - Number(right['_order']);
    if (orderDiff !== 0) return orderDiff;
    return String(left['id']) < String(right['id']) ? -1 : 1;
  });
  return methods.map((method) => {
    const copy: JsonObject = {};
    for (const [key, value] of Object.entries(method)) {
      if (key !== '_order') copy[key] = value;
    }
    return copy;
  });
}

export function buildCatalog(root: string = DEFAULT_ROOT): JsonObject {
  let isDirectory = false;
  try {
    isDirectory = statSync(root).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    throw new MethodCatalogError(`${root}：方法目录不存在`);
  }
  return { version: manifestVersion(root), methods: methodSources(root) };
}

export function renderCatalog(catalog: JsonObject): string {
  return pyJsonDumps(catalog, { indent: 2 }) + '\n';
}

export function writeCatalog(
  root: string = DEFAULT_ROOT,
  out: string | null = null,
): string {
  const target = out ?? join(root, 'catalog.json');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, renderCatalog(buildCatalog(root)), 'utf8');
  return target;
}

export interface CatalogCliOptions {
  root?: string;
  out?: string | null;
  check?: boolean;
}

function parseArgs(argv: string[]): CatalogCliOptions {
  const options: CatalogCliOptions = {};
  let index = 0;
  while (index < argv.length) {
    const argument = argv[index];
    if (argument === '--check') {
      options.check = true;
      index += 1;
      continue;
    }
    if (argument === '--root' || argument === '--out') {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new MethodCatalogError(`参数 ${argument} 需要一个值`);
      }
      if (argument === '--root') options.root = value;
      else options.out = value;
      index += 2;
      continue;
    }
    if (argument.startsWith('--root=')) {
      options.root = argument.slice('--root='.length);
      index += 1;
      continue;
    }
    if (argument.startsWith('--out=')) {
      options.out = argument.slice('--out='.length);
      index += 1;
      continue;
    }
    throw new MethodCatalogError(`无法识别的参数：${argument}`);
  }
  return options;
}

export function runMethodCatalog(argv: string[] = process.argv.slice(2)): number {
  let options: CatalogCliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${String((error as Error).message)}\n`);
    return 2;
  }
  const base = options.root ?? DEFAULT_ROOT;
  const target = options.out ?? join(base, 'catalog.json');
  let rendered: string;
  try {
    rendered = renderCatalog(buildCatalog(base));
  } catch (error) {
    if (error instanceof MethodCatalogError) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
    throw error;
  }
  if (options.check) {
    const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
    if (current !== rendered) {
      process.stderr.write(
        `${target} 已过期，请运行：node --import tsx tools/atd/method_catalog.ts\n`,
      );
      return 1;
    }
    return 0;
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, rendered, 'utf8');
  process.stdout.write(`已生成 ${target}\n`);
  return 0;
}

export const main = runMethodCatalog;

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  process.exit(runMethodCatalog());
}
