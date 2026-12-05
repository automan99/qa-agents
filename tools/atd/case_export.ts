/**
 * ATD `test-case-ir` → Case YAML v2 的确定性导出器。
 *
 * 设计依据：docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md
 *   §2 条目 10、§13.3（往返稳定：`YAML → IR → YAML` 幂等）。
 *
 * 导出以 `test-case-ir` 为唯一真相；当存在 `legacy_case_code` / `legacy_priority` /
 * `legacy_test_type` 时优先还原原始写法，否则使用可逆的默认词表映射。
 */
import { mkdirSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';

import {
  isDict,
  loadJson,
  ValueError,
  writeTextAtomic,
} from './common.js';
import { isSafeYamlRelPath } from './case_import.js';

export interface ExportCasesOptions {
  /** `test-case-ir.json` 的路径。 */
  irPath: string;
  /** 导出 YAML 的目标目录。 */
  outDir: string;
  /** 默认 yaml。 */
  format?: 'yaml';
}

export interface ExportCasesResult {
  files: string[];
  report: Record<string, unknown>;
}

/**
 * ATD `priority` → Case YAML v2 `priority`。
 * 依据 cospowers-test：只允许 `BVT / Level1 / Level2 / Level3`，永不输出 Level4。
 */
const PRIORITY_TO_LEVEL: Record<string, string> = {
  P0: 'BVT',
  P1: 'Level1',
  P2: 'Level2',
  P3: 'Level3',
};

const VALID_EXPORT_PRIORITIES = new Set(['BVT', 'Level1', 'Level2', 'Level3']);

/** Case YAML v2 允许的五个 case_type。 */
const VALID_CASE_TYPES = new Set([
  '功能用例',
  '性能用例',
  '可靠性用例',
  '兼容性用例',
  '安全性用例',
]);

/**
 * ATD `test_type` / `design_method` → Case YAML v2 `case_type`。
 * 顺序有意义：先匹配专门类别，再用功能类兜底。
 */
const CASE_TYPE_KEYWORDS: Array<{ caseType: string; tokens: string[] }> = [
  { caseType: '性能用例', tokens: ['性能', 'performance'] },
  { caseType: '可靠性用例', tokens: ['可靠性', 'reliability'] },
  { caseType: '兼容性用例', tokens: ['兼容性', 'compatibility', 'upgrade'] },
  { caseType: '安全性用例', tokens: ['安全性', 'security'] },
  {
    caseType: '功能用例',
    tokens: [
      '功能',
      'functional',
      'function',
      'boundary',
      'equivalence',
      'decision',
      'state',
      'scenario',
      'exception',
    ],
  },
];

/**
 * ATD 专有字段：只能放进 `extension_fields`，不能出现在 Case YAML v2 顶层。
 * `test_type` 永远不会被导出。
 */
const ATD_ONLY_FIELDS = [
  'design_method',
  'test_data',
  'requirement_ids',
  'test_point_ids',
  'objective',
  'environment',
  'pass_fail_criteria',
  'coverage_obligation_ids',
  'coverage_evidence',
  'quality_self_check',
  'risk_level',
  'rule_ids',
  'interface_refs',
  'coverage_dimensions',
  'inter_case_dependencies',
  'intent_hash',
  'automation_disposition',
];

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === 'string' ? item : String(item)));
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

interface SourceRefPath {
  /** 源文件相对路径，用于决定导出文件位置。 */
  filePath: string | null;
  /** Case YAML v2 的逻辑 `path` 字段。 */
  casePath: string | null;
}

function sourceRefPaths(testCase: Record<string, unknown>): SourceRefPath {
  const refs = Array.isArray(testCase['source_refs']) ? testCase['source_refs'] : [];
  let filePath: string | null = null;
  let casePath: string | null = null;
  for (const ref of refs) {
    if (!isDict(ref)) continue;
    const candidatePath = nonEmptyString(ref['path']);
    if (candidatePath !== null && filePath === null && isSafeYamlRelPath(candidatePath)) {
      filePath = candidatePath;
    }
    const candidateCasePath = nonEmptyString(ref['case_path']);
    if (candidateCasePath !== null && casePath === null) {
      casePath = candidateCasePath;
    }
  }
  return { filePath, casePath };
}

function buildSteps(testCase: Record<string, unknown>): Array<{ step: string; expected: string }> {
  const details = testCase['step_details'];
  if (Array.isArray(details) && details.length > 0) {
    return details
      .filter((item): item is Record<string, unknown> => isDict(item))
      .map((item) => ({
        step: item['action'] === undefined || item['action'] === null
          ? ''
          : String(item['action']),
        expected: item['expected'] === undefined || item['expected'] === null
          ? ''
          : String(item['expected']),
      }));
  }
  const steps = stringArray(testCase['steps']);
  const expected = stringArray(testCase['expected_results']);
  const length = Math.max(steps.length, expected.length);
  const pairs: Array<{ step: string; expected: string }> = [];
  for (let index = 0; index < length; index += 1) {
    pairs.push({ step: steps[index] ?? '', expected: expected[index] ?? '' });
  }
  return pairs;
}

function classifyCaseType(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  for (const { caseType, tokens } of CASE_TYPE_KEYWORDS) {
    for (const token of tokens) {
      if (normalized.includes(token.toLowerCase())) return caseType;
    }
  }
  return null;
}

function caseTypeFor(
  testCase: Record<string, unknown>,
  warnings: string[],
): string {
  // 合法的 legacy_test_type 原样优先。
  const legacy = nonEmptyString(testCase['legacy_test_type']);
  if (legacy !== null) {
    if (VALID_CASE_TYPES.has(legacy)) return legacy;
    warnings.push(`legacy_test_type 非法：${legacy}，已忽略`);
  }

  // 依次尝试 test_type、design_method；任一命中即可。
  for (const field of ['test_type', 'design_method'] as const) {
    const value = nonEmptyString(testCase[field]);
    if (value === null) continue;
    const mapped = classifyCaseType(value);
    if (mapped !== null) return mapped;
  }

  const raw =
    nonEmptyString(testCase['test_type']) ??
    nonEmptyString(testCase['design_method']) ??
    '缺失';
  warnings.push(`无法识别 case_type（test_type/design_method=${raw}），已回退为功能用例`);
  return '功能用例';
}

function priorityFor(
  testCase: Record<string, unknown>,
  warnings: string[],
): string {
  // 以 ATD priority 为准，保证 P0..P3 的固定映射；legacy 只用于告警与兜底。
  const legacy = nonEmptyString(testCase['legacy_priority']);
  if (legacy !== null && !VALID_EXPORT_PRIORITIES.has(legacy)) {
    warnings.push(`legacy_priority 非法：${legacy}，已按 ATD priority 映射`);
  }
  const priority = nonEmptyString(testCase['priority']);
  if (priority !== null) {
    const mapped = PRIORITY_TO_LEVEL[priority];
    if (mapped !== undefined) return mapped;
  }
  if (legacy !== null && VALID_EXPORT_PRIORITIES.has(legacy)) return legacy;
  warnings.push(`无法识别 priority：${priority ?? '缺失'}，已回退为 Level2`);
  return 'Level2';
}

function testMethodFor(testCase: Record<string, unknown>): string {
  const hasBindings = isDict(testCase['automation_bindings']);
  const disposition = nonEmptyString(testCase['automation_disposition']);
  return hasBindings || disposition === 'auto' ? '自动化测试' : '手工测试';
}

function existingTags(testCase: Record<string, unknown>): string[] {
  const tags: string[] = [];
  if (Array.isArray(testCase['tags'])) tags.push(...stringArray(testCase['tags']));
  const extensions = testCase['extensions'];
  if (isDict(extensions) && Array.isArray(extensions['tags'])) {
    tags.push(...stringArray(extensions['tags']));
  }
  return tags;
}

function buildExtensionFields(testCase: Record<string, unknown>): Record<string, unknown> {
  const extensions = isDict(testCase['extensions'])
    ? { ...testCase['extensions'] }
    : {};
  // Case YAML v2 顶层字段 / 禁止字段不能残留在 extension_fields 里。
  delete extensions['tags'];
  delete extensions['test_method'];
  delete extensions['test_type'];
  delete extensions['demand_id'];

  for (const field of ATD_ONLY_FIELDS) {
    const value = testCase[field];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    extensions[field] = value;
  }
  return extensions;
}

function buildTags(
  testCase: Record<string, unknown>,
  casePath: string | null,
  caseType: string,
): string[] {
  const tags: string[] = [];
  const module = nonEmptyString(testCase['module']);
  const primary = module ?? casePath;
  if (primary !== null) tags.push(primary);
  tags.push(caseType.replace(/用例$/, ''));
  tags.push(...existingTags(testCase));
  return [...new Set(tags.map((tag) => tag.trim()).filter((tag) => tag !== ''))];
}

function modulePathFor(testCase: Record<string, unknown>, casePath: string | null): string {
  if (casePath !== null) return casePath;
  const module = nonEmptyString(testCase['module']);
  return module ?? 'unclassified';
}

function buildCaseDocument(
  testCase: Record<string, unknown>,
  casePath: string | null,
  warnings: string[],
): Record<string, unknown> {
  const legacyCaseCode = nonEmptyString(testCase['legacy_case_code']);
  const caseId = nonEmptyString(testCase['case_id']) ?? 'TC-UNKNOWN';
  const title = nonEmptyString(testCase['title']) ?? caseId;
  const caseType = caseTypeFor(testCase, warnings);
  const priority = priorityFor(testCase, warnings);

  const document: Record<string, unknown> = {
    case_code: legacyCaseCode ?? caseId,
    name: title,
    path: modulePathFor(testCase, casePath),
    case_type: caseType,
    priority,
    test_method: testMethodFor(testCase),
    content: {
      preconditions: stringArray(testCase['preconditions']),
      steps: buildSteps(testCase),
      postconditions: stringArray(testCase['postconditions']),
    },
  };

  if (isDict(testCase['automation_bindings'])) {
    document['x-auto-keyword'] = testCase['automation_bindings'];
  }

  const extensions = isDict(testCase['extensions']) ? testCase['extensions'] : {};
  const demandId =
    nonEmptyString(testCase['legacy_demand_id']) ??
    nonEmptyString(extensions['demand_id']);
  if (demandId !== null) document['demand_id'] = demandId;

  const extensionFields = buildExtensionFields(testCase);
  if (Object.keys(extensionFields).length > 0) {
    document['extension_fields'] = extensionFields;
  }

  document['tags'] = buildTags(testCase, casePath, caseType);

  return document;
}

function selectTargetPath(
  testCase: Record<string, unknown>,
  filePath: string | null,
  used: Set<string>,
  outDir: string,
): string {
  const caseId = nonEmptyString(testCase['case_id']) ?? 'TC-UNKNOWN';
  const preferred = filePath !== null && filePath !== '' ? filePath : `${caseId}.yaml`;
  const candidates = [preferred, `${caseId}.yaml`, `${caseId}-export.yaml`];

  for (const candidate of candidates) {
    const normalized = candidate.replace(/\\/g, '/');
    const abs = resolve(outDir, normalized);
    if (abs !== outDir && !abs.startsWith(outDir + sep)) continue;
    if (abs === outDir) continue;
    if (used.has(abs)) continue;
    used.add(abs);
    return abs;
  }

  // 理论上不会到这里；兜底使用随机无关的稳定序号。
  let suffix = 2;
  for (;;) {
    const abs = join(outDir, `${caseId}-${suffix}.yaml`);
    if (!used.has(abs)) {
      used.add(abs);
      return abs;
    }
    suffix += 1;
  }
}

export function exportCases(options: ExportCasesOptions): ExportCasesResult {
  if (typeof options.irPath !== 'string' || options.irPath === '') {
    throw new ValueError('irPath 不能为空');
  }
  if (typeof options.outDir !== 'string' || options.outDir === '') {
    throw new ValueError('outDir 不能为空');
  }
  const format = options.format ?? 'yaml';
  if (format !== 'yaml') {
    throw new ValueError(`不支持的导出格式：${String(format)}`);
  }

  const ir = loadJson(options.irPath);
  const testCases = ir['test_cases'];
  if (!Array.isArray(testCases) || testCases.length === 0) {
    throw new ValueError(`test-case-ir 中没有可导出的用例：${options.irPath}`);
  }

  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });

  const files: string[] = [];
  const entries: Array<Record<string, unknown>> = [];
  const warnings: string[] = [];
  const used = new Set<string>();

  for (const raw of testCases) {
    if (!isDict(raw)) {
      throw new ValueError(`test-case-ir 中存在非对象用例：${options.irPath}`);
    }
    const caseWarnings: string[] = [];
    const refPaths = sourceRefPaths(raw);
    const target = selectTargetPath(raw, refPaths.filePath, used, outDir);
    const document = buildCaseDocument(raw, refPaths.casePath, caseWarnings);
    const text = stringifyYaml(document, { lineWidth: 0 });
    writeTextAtomic(target, text.endsWith('\n') ? text : `${text}\n`);

    const storedPath = target.startsWith(outDir + sep)
      ? target.slice(outDir.length + 1).split(sep).join('/')
      : basename(target);
    const caseId = raw['case_id'] ?? null;
    for (const warning of caseWarnings) {
      warnings.push(`${caseId ?? 'unknown'}：${warning}`);
    }
    files.push(target);
    entries.push({
      case_id: caseId,
      path: storedPath,
      source_path: refPaths.filePath,
      warnings: caseWarnings,
    });
  }

  const report: Record<string, unknown> = {
    format: 'yaml',
    ir_path: options.irPath,
    ir_artifact_id: ir['artifact_id'] ?? null,
    out_dir: options.outDir,
    total: testCases.length,
    exported: files.length,
    files: entries,
    warnings,
  };

  return { files, report };
}

/** 仅用于测试/调用方判断导出位置是否在 outDir 内。 */
export function isWithinDirectory(outDir: string, target: string): boolean {
  const resolvedOut = resolve(outDir);
  const resolvedTarget = resolve(target);
  return resolvedTarget === resolvedOut || resolvedTarget.startsWith(resolvedOut + sep);
}
