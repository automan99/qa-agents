/**
 * Case YAML v2 → ATD `test-case-ir` 的确定性导入器。
 *
 * 设计依据：docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md
 *   §2 条目 10、§6.11、§7.2 legacy-yaml 口径、§13.3 迁移与字段映射。
 *
 * 约束：
 * - 只做确定性运算：不联网、不调用 Python、不读取时钟做内容哈希。
 * - 缺失的语义字段进入 `unresolved`，绝不编造。
 * - 同一用例集同时存在 YAML 与 JSON 用例源时报 `E_DUAL_SOURCE`。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

import {
  isDict,
  pyJsonDumps,
  sha256File,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';

export const IMPORTER_VERSION = '1.0.0';
export const LEGACY_PROFILE = 'legacy-yaml';
export const SOURCE_FORMAT_YAML = 'case-yaml-v2';
export const SOURCE_FORMAT_JSON = 'case-json-v2';

export type SourceFormat = typeof SOURCE_FORMAT_YAML | typeof SOURCE_FORMAT_JSON;

export interface ImportCasesOptions {
  /** 源文件或目录。 */
  sourceRoot: string;
  /** run 目录；产物写入 `<runDir>/artifacts/`。 */
  runDir: string;
  projectId: string;
  /** 默认取 run 目录名，否则 `import`。 */
  taskId?: string;
  sourceFormat?: 'case-yaml-v2';
  /** 默认 legacy-yaml。 */
  profile?: 'legacy-yaml';
  /** 只计算、不落盘。 */
  dryRun?: boolean;
}

export interface ImportCasesResult {
  caseIrPath: string;
  importReportPath: string;
  testCaseIr: Record<string, unknown>;
  importReport: Record<string, unknown>;
}

/** 同一用例集出现两个可写来源时抛出，`code === 'E_DUAL_SOURCE'`。 */
export class DualSourceError extends Error {
  readonly code = 'E_DUAL_SOURCE';

  constructor(message: string) {
    super(message);
    this.name = 'DualSourceError';
  }
}

/* ------------------------------------------------------------------ */
/* 字段词表                                                            */
/* ------------------------------------------------------------------ */

/** Case YAML v2 `case_type` → ATD `test_type`。未知值原样保留。 */
export const CASE_TYPE_TO_TEST_TYPE: Record<string, string> = {
  功能用例: '功能',
  性能用例: '性能',
  可靠性用例: '可靠性',
  兼容性用例: '兼容性',
  安全性用例: '安全性',
};

/**
 * Case YAML v2 `priority` → ATD `priority`。
 *
 * 依据 cospowers-test 的 `script_checks.mjs`：合法优先级是
 * `BVT / Level1 / Level2 / Level3`（没有 Level4）。
 * `Level4` 仅作为存量容错映射为 `P3` 并给出警告。
 */
export const LEVEL_TO_PRIORITY: Record<string, string> = {
  BVT: 'P0',
  Level1: 'P1',
  Level2: 'P2',
  Level3: 'P3',
};

const LEGACY_LEVEL4 = 'Level4';
const ATD_PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const RUNTIME_ONLY_FIELDS = ['status', 'ref'];

/** 已经由导入器显式映射的 case 级键；其余进入 `extensions`。 */
const KNOWN_CASE_KEYS = new Set([
  'case_code',
  'name',
  'path',
  'case_type',
  'priority',
  'content',
  'x-auto-keyword',
  'extension_fields',
  'demand_id',
  'tags',
  'test_method',
  'test_type',
  'status',
  'ref',
  'design_method',
  'test_point_ids',
  'requirement_ids',
  'test_data',
  'objective',
  'environment',
  'pass_fail_criteria',
  'coverage_obligation_ids',
  'coverage_evidence',
  'quality_self_check',
  'risk_level',
  'rule_ids',
  'interface_refs',
  'inter_case_dependencies',
  'intent_hash',
  'coverage_dimensions',
  'automation_disposition',
  'postconditions',
]);

/** 原样透传到 IR 的可选字段（存在才写）。 */
const PASSTHROUGH_CASE_FIELDS = [
  'objective',
  'environment',
  'pass_fail_criteria',
  'coverage_obligation_ids',
  'coverage_evidence',
  'quality_self_check',
  'risk_level',
  'rule_ids',
  'interface_refs',
  'inter_case_dependencies',
  'intent_hash',
  'coverage_dimensions',
  'automation_disposition',
];

/**
 * ATD 专有字段：导出时放进 Case YAML v2 的 `extension_fields`，导入时恢复回顶层。
 * 这是固定集合，保证 ATD-native IR 的往返不丢失语义字段；未知扩展键仍留在
 * `extensions` 中。
 */
export const ATD_EXTENSION_KEYS = [
  'design_method',
  'test_data',
  'requirement_ids',
  'test_point_ids',
  'rule_ids',
  'risk_level',
  'objective',
  'environment',
  'pass_fail_criteria',
  'coverage_obligation_ids',
  'coverage_evidence',
  'quality_self_check',
  'inter_case_dependencies',
  'intent_hash',
  'coverage_dimensions',
  'interface_refs',
  // 导出侧也会放入 extension_fields，一并恢复以保持往返稳定。
  'automation_disposition',
] as const;

const ATD_EXTENSION_KEY_SET = new Set<string>(ATD_EXTENSION_KEYS);

const MANIFEST_NAMES = [
  'case-set-manifest.json',
  'case-set-manifest.yaml',
  'case-set-manifest.yml',
];

const RUN_ARTIFACT_JSON_NAMES = new Set([
  'run.json',
  'run-manifest.json',
  'test-case-ir.json',
  'import-report-ir.json',
  'case-set-manifest.json',
]);

/* ------------------------------------------------------------------ */
/* 内部类型                                                            */
/* ------------------------------------------------------------------ */

type Format = 'yaml' | 'json';

interface LoadedFile {
  abs: string;
  /** 相对 sourceRoot 目录的 POSIX 路径；单文件源时为文件名。 */
  rel: string;
  format: Format;
  hash: string;
  payload?: unknown;
  parseError?: string;
  hasCase: boolean;
}

interface NormalizedCase {
  caseId: string;
  artifact: Record<string, unknown>;
  mapped: string[];
  defaulted: string[];
  semanticDefaulted: string[];
  unresolved: string[];
  skippedFields: string[];
  warnings: string[];
}

interface FileEntry {
  source_path: string;
  source_hash: string;
  case_id: string | null;
  status: 'mapped' | 'defaulted' | 'unresolved' | 'ambiguous' | 'skipped';
  mapped_fields: string[];
  defaulted_fields: string[];
  unresolved_fields: string[];
  skipped_fields: string[];
  warnings: string[];
}

interface NormalizeFailure {
  ok: false;
  caseId: string | null;
  warnings: string[];
}

interface NormalizeSuccess {
  ok: true;
  value: NormalizedCase;
}

type NormalizeOutcome = NormalizeSuccess | NormalizeFailure;

/* ------------------------------------------------------------------ */
/* 通用辅助                                                            */
/* ------------------------------------------------------------------ */

function toPosix(value: string): string {
  return value.split(sep).join('/');
}

function stringValue(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value;
  return null;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((item) => (typeof item === 'string' ? item : String(item)));
}

/** “缺失或为空”：用于判断顶层是否应让位给 extension_fields 里的恢复值。 */
function isEmptyFieldValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (isDict(value)) return Object.keys(value).length === 0;
  return false;
}

function lastPathSegment(value: string): string {
  const parts = value.split(/[\\/]+/).filter((part) => part !== '');
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

/** 规范化 case_code：大写，下划线/空白 → `-`，补齐 `TC-` 前缀。 */
export function normalizeCaseId(raw: string): string {
  let value = raw.trim().toUpperCase();
  value = value.replace(/[\s_]+/g, '-');
  value = value.replace(/[^A-Z0-9-]+/g, '-');
  value = value.replace(/-+/g, '-');
  value = value.replace(/^-+/, '').replace(/-+$/, '');
  if (!value.startsWith('TC-')) value = `TC-${value}`;
  return value;
}

function isValidCaseId(caseId: string): boolean {
  return /^TC-[A-Z0-9-]+$/.test(caseId) && caseId.length > 3;
}

function isCaseLike(value: unknown): value is Record<string, unknown> {
  if (!isDict(value)) return false;
  const code = value['case_code'];
  const name = value['name'];
  return (
    typeof code === 'string' &&
    code.trim() !== '' &&
    typeof name === 'string' &&
    name.trim() !== ''
  );
}

function payloadHasCase(payload: unknown): boolean {
  if (Array.isArray(payload)) return payload.some((item) => isCaseLike(item));
  return isCaseLike(payload);
}

function readManifest(rootDir: string): Format | null {
  for (const name of MANIFEST_NAMES) {
    const path = join(rootDir, name);
    if (!existsSync(path)) continue;
    let parsed: unknown;
    try {
      const text = readFileSync(path, 'utf8');
      parsed = name.endsWith('.json') ? JSON.parse(text) : parseYaml(text);
    } catch (error) {
      throw new ValueError(
        `用例集清单无法解析：${path}（${(error as Error).message}）`,
      );
    }
    if (!isDict(parsed)) {
      throw new ValueError(`用例集清单必须是对象：${path}`);
    }
    const declared = parsed['source_format'];
    if (declared === 'yaml') return 'yaml';
    if (declared === 'json') return 'json';
    if (declared !== undefined) {
      throw new ValueError(
        `用例集清单 source_format 只能是 yaml 或 json：${path}`,
      );
    }
    return null;
  }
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

function isRunArtifactJson(abs: string, rootAbs: string): boolean {
  const name = basename(abs);
  if (RUN_ARTIFACT_JSON_NAMES.has(name)) return true;
  const rel = toPosix(relative(rootAbs, abs));
  const segments = rel.split('/');
  if (segments.includes('artifacts')) return true;
  // 目录本身是 run（含 run.json）时，其下 JSON 不是源候选。
  let current = dirname(abs);
  for (;;) {
    if (current === rootAbs) break;
    if (existsSync(join(current, 'run.json'))) return true;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

function candidateExtension(abs: string): Format | null {
  if (/\.ya?ml$/i.test(abs)) return 'yaml';
  if (/\.json$/i.test(abs)) return 'json';
  return null;
}

/* ------------------------------------------------------------------ */
/* 读取与解析源文件                                                     */
/* ------------------------------------------------------------------ */

function loadSourceFile(
  abs: string,
  rootDir: string,
  format: Format,
): LoadedFile {
  const rel = toPosix(relative(rootDir, abs)) || basename(abs);
  const hash = sha256File(abs);
  let payload: unknown;
  let parseError: string | undefined;
  try {
    const text = readFileSync(abs, 'utf8');
    payload = format === 'json' ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    parseError = (error as Error).message;
  }
  return {
    abs,
    rel,
    format,
    hash,
    payload,
    parseError,
    hasCase: parseError === undefined ? payloadHasCase(payload) : false,
  };
}

/* ------------------------------------------------------------------ */
/* 单用例规范化                                                        */
/* ------------------------------------------------------------------ */

function normalizePriority(
  raw: unknown,
  defaulted: string[],
  semanticDefaulted: string[],
  warnings: string[],
): { priority: string; legacy: string | null; defaulted: boolean } {
  const legacy = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
  if (legacy !== null) {
    if (legacy === LEGACY_LEVEL4) {
      // Level4 不在 cospowers-test 的合法词表中，仅做存量容错。
      warnings.push('Level4 不是合法的 Case YAML v2 优先级，已兼容映射为 P3');
      return { priority: 'P3', legacy, defaulted: false };
    }
    if (legacy in LEVEL_TO_PRIORITY) {
      return { priority: LEVEL_TO_PRIORITY[legacy], legacy, defaulted: false };
    }
    if (ATD_PRIORITIES.has(legacy)) {
      return { priority: legacy, legacy, defaulted: false };
    }
    warnings.push(`未知 priority：${legacy}，已回退为 P2`);
  } else {
    warnings.push('缺少 priority，已回退为 P2');
  }
  defaulted.push('priority');
  semanticDefaulted.push('priority');
  return { priority: 'P2', legacy, defaulted: true };
}

function normalizeCaseType(
  raw: unknown,
  defaulted: string[],
  semanticDefaulted: string[],
  warnings: string[],
): { testType: string; legacy: string | null; defaulted: boolean } {
  const legacy = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
  if (legacy !== null) {
    const canonical = CASE_TYPE_TO_TEST_TYPE[legacy];
    if (canonical !== undefined) {
      return { testType: canonical, legacy, defaulted: false };
    }
    // 其他 case_type 值不阻断导入：保留原值并告警，交给映射阶段处理。
    warnings.push(`未知 case_type：${legacy}，已原样保留为 test_type`);
    return { testType: legacy, legacy, defaulted: false };
  }
  warnings.push('缺少 case_type，已记为未分类');
  defaulted.push('test_type');
  semanticDefaulted.push('test_type');
  return { testType: '未分类', legacy, defaulted: true };
}

interface StepPair {
  step: string;
  expected: string;
}

function parseSteps(
  rawContent: Record<string, unknown>,
): { pairs: StepPair[] } | null {
  const rawSteps = rawContent['steps'];
  if (rawSteps === undefined) return { pairs: [] };
  if (!Array.isArray(rawSteps)) return null;
  const pairs: StepPair[] = [];
  for (const item of rawSteps) {
    if (typeof item === 'string') {
      pairs.push({ step: item, expected: '' });
      continue;
    }
    if (!isDict(item)) return null;
    const step = item['step'];
    const expected = item['expected'];
    pairs.push({
      step: step === undefined || step === null ? '' : String(step),
      expected: expected === undefined || expected === null ? '' : String(expected),
    });
  }
  return { pairs };
}

function normalizeCase(
  raw: Record<string, unknown>,
  file: LoadedFile,
  sourceFormat: SourceFormat,
): NormalizeOutcome {
  const rawCode = String(raw['case_code']);
  const caseId = normalizeCaseId(rawCode);
  if (!isValidCaseId(caseId)) {
    return {
      ok: false,
      caseId: null,
      warnings: [`case_code 无法规范化为有效 ID：${rawCode}`],
    };
  }

  const title = String(raw['name']).trim();
  if (title === '') {
    return { ok: false, caseId, warnings: ['name 为空'] };
  }

  const mapped: string[] = ['title', 'legacy_case_code'];
  const defaulted: string[] = [
    'version',
    'change_status',
    'status',
    'source_format',
    'import_profile',
    'source_refs',
  ];
  const semanticDefaulted: string[] = [];
  const unresolved: string[] = [];
  const skippedFields: string[] = [];
  const warnings: string[] = [];

  // module：取 path 的最后一段。
  const rawPath = typeof raw['path'] === 'string' ? raw['path'] : null;
  let module: string;
  if (rawPath !== null && rawPath.trim() !== '') {
    module = lastPathSegment(rawPath) || 'unclassified';
    mapped.push('module');
  } else {
    module = 'unclassified';
    defaulted.push('module');
    semanticDefaulted.push('module');
    warnings.push('缺少 path，module 记为 unclassified');
  }

  const { testType, legacy: legacyTestType, defaulted: testTypeDefaulted } =
    normalizeCaseType(
      raw['case_type'],
      defaulted,
      semanticDefaulted,
      warnings,
    );
  if (!testTypeDefaulted) mapped.push('test_type');

  const { priority, legacy: legacyPriority, defaulted: priorityDefaulted } =
    normalizePriority(
      raw['priority'],
      defaulted,
      semanticDefaulted,
      warnings,
    );
  if (!priorityDefaulted) mapped.push('priority');

  // content 结构错误视为 malformed（ambiguous），而不是静默跳过。
  let content: Record<string, unknown> = {};
  const rawContent = raw['content'];
  if (rawContent !== undefined && rawContent !== null) {
    if (!isDict(rawContent)) {
      return { ok: false, caseId, warnings: ['content 必须是对象'] };
    }
    content = rawContent;
  }

  let preconditions: string[] = [];
  const rawPreconditions = content['preconditions'];
  if (rawPreconditions !== undefined && rawPreconditions !== null) {
    const parsed = stringArray(rawPreconditions);
    if (parsed === null) {
      return { ok: false, caseId, warnings: ['content.preconditions 必须是字符串数组'] };
    }
    preconditions = parsed;
    mapped.push('preconditions');
  } else {
    defaulted.push('preconditions');
    semanticDefaulted.push('preconditions');
  }

  const parsedSteps = parseSteps(content);
  if (parsedSteps === null) {
    return {
      ok: false,
      caseId,
      warnings: ['content.steps 必须是 {step, expected} 数组'],
    };
  }
  const stepPairs = parsedSteps.pairs;
  const steps = stepPairs.map((pair) => pair.step);
  const expectedResults = stepPairs.map((pair) => pair.expected);
  const stepDetails = stepPairs.map((pair, index) => ({
    index: index + 1,
    action: pair.step,
    expected: pair.expected,
  }));
  if (content['steps'] !== undefined) {
    mapped.push('steps', 'expected_results', 'step_details');
  } else {
    defaulted.push('steps', 'expected_results', 'step_details');
    semanticDefaulted.push('steps');
  }

  let postconditions: string[] | null = null;
  const rawPostconditions = content['postconditions'];
  if (rawPostconditions !== undefined && rawPostconditions !== null) {
    const parsed = stringArray(rawPostconditions);
    if (parsed === null) {
      return { ok: false, caseId, warnings: ['content.postconditions 必须是字符串数组'] };
    }
    if (parsed.length > 0) {
      postconditions = parsed;
      mapped.push('postconditions');
    }
  } else if (raw['postconditions'] !== undefined) {
    const parsed = stringArray(raw['postconditions']);
    if (parsed !== null && parsed.length > 0) {
      postconditions = parsed;
      mapped.push('postconditions');
    }
  }

  // ATD-native 往返：`extension_fields` 里的 ATD 专有字段恢复回顶层，
  // 但只在顶层缺失/为空时生效，绝不覆盖显式顶层值。
  const rawExtensionFields = raw['extension_fields'];
  const extensionSource: Record<string, unknown> = isDict(rawExtensionFields)
    ? rawExtensionFields
    : {};
  const restoredFields: string[] = [];
  const resolveField = (field: string): unknown => {
    const explicit = raw[field];
    if (!isEmptyFieldValue(explicit)) return explicit;
    const fallback = extensionSource[field];
    if (
      ATD_EXTENSION_KEY_SET.has(field) &&
      !isEmptyFieldValue(fallback) &&
      !restoredFields.includes(field)
    ) {
      restoredFields.push(field);
      return fallback;
    }
    return explicit;
  };

  // 语义字段：存在才写；缺失进入 unresolved，不编造。
  const designMethod = stringValue(resolveField('design_method'));
  if (designMethod !== null) {
    mapped.push('design_method');
  } else {
    unresolved.push('design_method');
  }

  const testData = resolveField('test_data');
  let testDataValue: unknown[] | null = null;
  if (Array.isArray(testData) && testData.length > 0) {
    testDataValue = testData;
    mapped.push('test_data');
  } else {
    unresolved.push('test_data');
  }

  const requirementIds = resolveField('requirement_ids');
  let requirementIdsValue: string[] | null = null;
  if (Array.isArray(requirementIds) && requirementIds.length > 0) {
    requirementIdsValue = stringArray(requirementIds) ?? [];
    mapped.push('requirement_ids');
  } else {
    unresolved.push('requirement_ids');
  }

  const testPointIds = resolveField('test_point_ids');
  let testPointIdsValue: string[] | null = null;
  if (Array.isArray(testPointIds) && testPointIds.length > 0) {
    testPointIdsValue = stringArray(testPointIds) ?? [];
    mapped.push('test_point_ids');
  } else {
    unresolved.push('test_point_ids');
  }

  // x-auto-keyword：三段绑定原样保留。
  const rawAutomationBindings = raw['x-auto-keyword'];
  const automationBindings = isDict(rawAutomationBindings)
    ? rawAutomationBindings
    : undefined;
  if (rawAutomationBindings !== undefined && automationBindings === undefined) {
    warnings.push('x-auto-keyword 不是对象，已忽略');
  }
  if (automationBindings !== undefined) {
    mapped.push('automation_bindings');
  }

  // extensions 先收集 extension_fields 与未知顶层字段；恢复成功的 ATD 键稍后移除。
  const extensions: Record<string, unknown> = {};
  if (rawExtensionFields !== undefined) {
    if (isDict(rawExtensionFields)) {
      Object.assign(extensions, rawExtensionFields);
    } else {
      warnings.push('extension_fields 不是对象，已忽略');
    }
  }
  for (const [key, value] of Object.entries(raw)) {
    if (KNOWN_CASE_KEYS.has(key)) continue;
    extensions[key] = value;
  }

  const demandId = stringValue(raw['demand_id']);
  if (demandId !== null) mapped.push('legacy_demand_id');

  // Case YAML v2 顶层字段：tags / test_method（缺失不阻断，tags 缺失仅为 Low）。
  const rawTags = raw['tags'];
  let tagsValue: string[] | null = null;
  if (rawTags !== undefined) {
    if (Array.isArray(rawTags)) {
      tagsValue = stringArray(rawTags) ?? [];
      mapped.push('tags');
    } else {
      warnings.push('tags 必须是字符串数组，已忽略');
    }
  }
  const testMethod = stringValue(raw['test_method']);
  if (testMethod !== null) mapped.push('test_method');

  for (const field of RUNTIME_ONLY_FIELDS) {
    if (raw[field] !== undefined) skippedFields.push(field);
  }

  const sourceRef: Record<string, unknown> = {
    source: sourceFormat,
    path: file.rel,
    sha256: file.hash,
  };
  if (rawPath !== null && rawPath.trim() !== '') {
    // 保留原始逻辑路径，供 export 还原 Case YAML v2 的 `path`。
    sourceRef['case_path'] = rawPath;
  }

  const artifact: Record<string, unknown> = {
    case_id: caseId,
    title,
    module,
    priority,
    test_type: testType,
    legacy_case_code: rawCode,
    source_format: sourceFormat,
    import_profile: LEGACY_PROFILE,
    preconditions,
    steps,
    expected_results: expectedResults,
    step_details: stepDetails,
    source_refs: [sourceRef],
    version: 1,
    change_status: 'NEW',
    status: 'draft',
  };
  if (legacyPriority !== null) artifact['legacy_priority'] = legacyPriority;
  if (legacyTestType !== null) artifact['legacy_test_type'] = legacyTestType;
  if (postconditions !== null) artifact['postconditions'] = postconditions;
  if (designMethod !== null) artifact['design_method'] = designMethod;
  if (testDataValue !== null) artifact['test_data'] = testDataValue;
  if (requirementIdsValue !== null) artifact['requirement_ids'] = requirementIdsValue;
  if (testPointIdsValue !== null) artifact['test_point_ids'] = testPointIdsValue;
  if (automationBindings !== undefined) {
    artifact['automation_bindings'] = automationBindings;
  }
  if (demandId !== null) artifact['legacy_demand_id'] = demandId;
  if (tagsValue !== null) artifact['tags'] = tagsValue;
  if (testMethod !== null) artifact['test_method'] = testMethod;

  for (const field of PASSTHROUGH_CASE_FIELDS) {
    const value = resolveField(field);
    if (value === undefined || value === null) continue;
    // 避免把空值写入带 minItems/minLength 的 schema 字段。
    if (typeof value === 'string' && value.trim() === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    artifact[field] = value;
    mapped.push(field);
  }

  // 已恢复到顶层的 ATD 专有字段不重复留在 extensions；未知键继续保留。
  for (const field of restoredFields) delete extensions[field];
  if (Object.keys(extensions).length > 0) {
    artifact['extensions'] = extensions;
    if (!mapped.includes('extensions')) mapped.push('extensions');
  }

  // 恢复成功的字段不应再出现在 unresolved_fields。
  for (const field of restoredFields) {
    const index = unresolved.indexOf(field);
    if (index >= 0) unresolved.splice(index, 1);
  }
  if (unresolved.length > 0) artifact['unresolved_fields'] = [...unresolved];

  return {
    ok: true,
    value: {
      caseId,
      artifact,
      mapped: [...new Set(mapped)],
      defaulted: [...new Set(defaulted)],
      semanticDefaulted: [...new Set(semanticDefaulted)],
      unresolved,
      skippedFields,
      warnings,
    },
  };
}

function statusFor(value: NormalizedCase): FileEntry['status'] {
  if (value.unresolved.length > 0) return 'unresolved';
  if (value.semanticDefaulted.length > 0) return 'defaulted';
  return 'mapped';
}

function entryFor(value: NormalizedCase, file: LoadedFile): FileEntry {
  return {
    source_path: file.rel,
    source_hash: file.hash,
    case_id: value.caseId,
    status: statusFor(value),
    mapped_fields: value.mapped,
    defaulted_fields: value.defaulted,
    unresolved_fields: value.unresolved,
    skipped_fields: value.skippedFields,
    warnings: value.warnings,
  };
}

function skippedEntry(file: LoadedFile, warning?: string): FileEntry {
  return {
    source_path: file.rel,
    source_hash: file.hash,
    case_id: null,
    status: 'skipped',
    mapped_fields: [],
    defaulted_fields: [],
    unresolved_fields: [],
    skipped_fields: [],
    warnings: warning === undefined ? [] : [warning],
  };
}

function ambiguousEntry(
  file: LoadedFile,
  caseId: string | null,
  warnings: string[],
): FileEntry {
  return {
    source_path: file.rel,
    source_hash: file.hash,
    case_id: caseId,
    status: 'ambiguous',
    mapped_fields: [],
    defaulted_fields: [],
    unresolved_fields: [],
    skipped_fields: [],
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 扫描与来源判定                                                       */
/* ------------------------------------------------------------------ */

function listCandidateFiles(
  sourceRoot: string,
  forcedFormat: Format | null,
): { rootDir: string; files: Array<{ abs: string; format: Format }> } {
  const resolved = resolve(sourceRoot);
  const stat = statSync(resolved); // 缺失时抛出原生 ENOENT
  if (stat.isFile()) {
    const format = candidateExtension(resolved);
    if (format === null) {
      throw new ValueError(`不支持的用例源文件扩展名：${sourceRoot}`);
    }
    if (forcedFormat !== null && forcedFormat !== format) {
      throw new ValueError(
        `用例集清单声明 source_format=${forcedFormat}，但源文件是 ${format}：${sourceRoot}`,
      );
    }
    const rootDir = dirname(resolved);
    if (format === 'json' && isRunArtifactJson(resolved, rootDir)) {
      throw new ValueError(`run 产物 JSON 不是用例源候选：${sourceRoot}`);
    }
    return { rootDir, files: [{ abs: resolved, format }] };
  }

  if (!stat.isDirectory()) {
    throw new ValueError(`用例源必须是文件或目录：${sourceRoot}`);
  }

  const out: string[] = [];
  walkFiles(resolved, out);
  const files: Array<{ abs: string; format: Format }> = [];
  for (const abs of out) {
    const name = basename(abs);
    if (MANIFEST_NAMES.includes(name)) continue;
    const format = candidateExtension(abs);
    if (format === null) continue;
    if (forcedFormat !== null && forcedFormat !== format) continue;
    if (format === 'json' && isRunArtifactJson(abs, resolved)) continue;
    files.push({ abs, format });
  }
  files.sort((a, b) => a.abs.localeCompare(b.abs));
  return { rootDir: resolved, files };
}

/* ------------------------------------------------------------------ */
/* 主导出                                                              */
/* ------------------------------------------------------------------ */

export function importCases(options: ImportCasesOptions): ImportCasesResult {
  if (typeof options.sourceRoot !== 'string' || options.sourceRoot === '') {
    throw new ValueError('sourceRoot 不能为空');
  }
  if (typeof options.runDir !== 'string' || options.runDir === '') {
    throw new ValueError('runDir 不能为空');
  }
  if (typeof options.projectId !== 'string' || options.projectId === '') {
    throw new ValueError('projectId 不能为空');
  }
  if (options.sourceFormat !== undefined && options.sourceFormat !== SOURCE_FORMAT_YAML) {
    throw new ValueError(`不支持的 sourceFormat：${String(options.sourceFormat)}`);
  }
  if (options.profile !== undefined && options.profile !== LEGACY_PROFILE) {
    throw new ValueError(`不支持的 import profile：${String(options.profile)}`);
  }

  const sourceRootResolved = resolve(options.sourceRoot);
  const sourceIsFile =
    existsSync(sourceRootResolved) && statSync(sourceRootResolved).isFile();
  const rootDir = sourceIsFile ? dirname(sourceRootResolved) : sourceRootResolved;
  const forcedFormat = readManifest(rootDir);

  const { files } = listCandidateFiles(options.sourceRoot, forcedFormat);
  if (files.length === 0) {
    throw new ValueError(`未找到用例源文件：${options.sourceRoot}`);
  }

  const loaded = files.map(({ abs, format }) => loadSourceFile(abs, rootDir, format));

  // 双来源检测：无清单时，YAML 用例文件和 JSON 用例文件同时存在即拒绝。
  if (forcedFormat === null) {
    const hasYamlCases = loaded.some((file) => file.format === 'yaml' && file.hasCase);
    const hasJsonCases = loaded.some((file) => file.format === 'json' && file.hasCase);
    if (hasYamlCases && hasJsonCases) {
      throw new DualSourceError(
        '同一用例集同时存在 YAML 与 JSON 用例源（E_DUAL_SOURCE），请声明 case-set-manifest 后重试',
      );
    }
  }

  const imported: NormalizedCase[] = [];
  const fileEntries: FileEntry[] = [];
  const unresolvedEntries: Array<{ case_id: string; field: string; reason: string }> = [];
  const seenIds = new Set<string>();
  let ambiguousCount = 0;
  let skippedCount = 0;

  for (const file of loaded) {
    if (file.parseError !== undefined) {
      // 目录扫描里的非用例 JSON（如 package.json）解析失败不代表用例源损坏；
      // 显式指定的单文件 JSON 源仍按 ambiguous 记账。
      if (file.format === 'json' && !sourceIsFile) continue;
      fileEntries.push(
        ambiguousEntry(file, null, [`源文件无法解析：${file.parseError}`]),
      );
      ambiguousCount += 1;
      continue;
    }
    if (!file.hasCase) {
      if (file.format === 'yaml') {
        fileEntries.push(skippedEntry(file, '缺少 case_code 或 name，非用例 YAML'));
        skippedCount += 1;
      }
      continue;
    }

    const entries = Array.isArray(file.payload) ? file.payload : [file.payload];
    for (const raw of entries) {
      if (!isCaseLike(raw)) {
        if (file.format === 'yaml') {
          fileEntries.push(skippedEntry(file, '缺少 case_code 或 name，非用例条目'));
          skippedCount += 1;
        }
        continue;
      }

      const preliminary = normalizeCaseId(String(raw['case_code']));
      if (seenIds.has(preliminary)) {
        fileEntries.push(
          ambiguousEntry(file, preliminary, [`重复的 case_id：${preliminary}`]),
        );
        ambiguousCount += 1;
        continue;
      }

      const outcome = normalizeCase(
        raw,
        file,
        file.format === 'json' ? SOURCE_FORMAT_JSON : SOURCE_FORMAT_YAML,
      );
      if (!outcome.ok) {
        fileEntries.push(ambiguousEntry(file, outcome.caseId, outcome.warnings));
        ambiguousCount += 1;
        continue;
      }

      const value = outcome.value;
      seenIds.add(value.caseId);
      imported.push(value);
      fileEntries.push(entryFor(value, file));
      for (const field of value.unresolved) {
        unresolvedEntries.push({
          case_id: value.caseId,
          field,
          reason: 'not_in_source',
        });
      }
    }
  }

  if (imported.length === 0) {
    const details = fileEntries
      .flatMap((entry) => entry.warnings)
      .filter((warning) => warning !== '');
    throw new ValueError(
      `没有可导入的用例：${options.sourceRoot}` +
        (details.length > 0 ? `（${details.join('；')}）` : ''),
    );
  }

  imported.sort((a, b) => a.caseId.localeCompare(b.caseId));
  fileEntries.sort((a, b) => {
    const byPath = a.source_path.localeCompare(b.source_path);
    if (byPath !== 0) return byPath;
    return (a.case_id ?? '').localeCompare(b.case_id ?? '');
  });
  unresolvedEntries.sort((a, b) => {
    const byCase = a.case_id.localeCompare(b.case_id);
    return byCase !== 0 ? byCase : a.field.localeCompare(b.field);
  });

  const testCases = imported.map((value) => value.artifact);
  const casesJson = pyJsonDumps(testCases, { sortKeys: true });
  const contentHash = sha256Text(casesJson);
  const contentHex = contentHash.slice('sha256:'.length);

  const taskId =
    options.taskId !== undefined && options.taskId !== ''
      ? options.taskId
      : basename(resolve(options.runDir)) || 'import';

  // 汇总来源引用（去重、按 path 稳定排序）。
  const refMap = new Map<string, Record<string, unknown>>();
  for (const value of imported) {
    for (const ref of value.artifact['source_refs'] as Array<Record<string, unknown>>) {
      const key = String(ref['path']);
      if (!refMap.has(key)) refMap.set(key, ref);
    }
  }
  const envelopeSourceRefs = [...refMap.values()].sort((a, b) =>
    String(a['path']).localeCompare(String(b['path'])),
  );

  const detectedFormat: SourceFormat = imported.some(
    (value) => value.artifact['source_format'] === SOURCE_FORMAT_JSON,
  )
    ? SOURCE_FORMAT_JSON
    : SOURCE_FORMAT_YAML;

  const testCaseIr: Record<string, unknown> = {
    artifact_id: `TCIR-${contentHex.slice(0, 12)}`,
    artifact_type: 'test_case_ir',
    schema_version: '2.0',
    project_id: options.projectId,
    task_id: taskId,
    source_refs: envelopeSourceRefs,
    created_by: 'case-import',
    created_at: utcNow(),
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    source_format: detectedFormat,
    import_profile: LEGACY_PROFILE,
    publish_eligible: false,
    test_cases: testCases,
  };

  const summary = {
    total: imported.length + ambiguousCount,
    mapped: imported.length,
    defaulted: imported.filter((value) => statusFor(value) === 'defaulted').length,
    unresolved: imported.filter((value) => value.unresolved.length > 0).length,
    ambiguous: ambiguousCount,
    skipped: skippedCount,
  };

  const importIdHash = sha256Text(
    pyJsonDumps(
      { source_format: detectedFormat, source_refs: envelopeSourceRefs },
      { sortKeys: true },
    ),
  );
  const importId = `IMP-${importIdHash.slice('sha256:'.length, 'sha256:'.length + 12)}`;

  const reportCore: Record<string, unknown> = {
    import_id: importId,
    source_format: detectedFormat,
    source_root: options.sourceRoot,
    importer_version: IMPORTER_VERSION,
    profile: LEGACY_PROFILE,
    publish_eligible: false,
    summary,
    files: fileEntries,
    unresolved: unresolvedEntries,
    warnings: [],
  };
  const reportHash = sha256Text(pyJsonDumps(reportCore, { sortKeys: true }));
  const reportHex = reportHash.slice('sha256:'.length);

  const importReport: Record<string, unknown> = {
    artifact_id: `IMPIR-${reportHex.slice(0, 12)}`,
    artifact_type: 'import_report_ir',
    schema_version: '1.0',
    project_id: options.projectId,
    task_id: taskId,
    source_refs: envelopeSourceRefs,
    created_by: 'case-import',
    created_at: utcNow(),
    version: 1,
    content_hash: reportHash,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    ...reportCore,
  };

  const caseIrPath = join(options.runDir, 'artifacts', 'test-case-ir.json');
  const importReportPath = join(options.runDir, 'artifacts', 'import-report-ir.json');

  if (!options.dryRun) {
    writeJsonAtomic(caseIrPath, testCaseIr);
    writeJsonAtomic(importReportPath, importReport);
  }

  return { caseIrPath, importReportPath, testCaseIr, importReport };
}

/** 判断路径是否为安全的相对路径（不绝对、不含 `..`、以 yaml 结尾）。 */
export function isSafeYamlRelPath(value: string): boolean {
  if (value === '' || isAbsolute(value)) return false;
  const normalized = value.replace(/\\/g, '/');
  if (!/\.ya?ml$/i.test(normalized)) return false;
  return !normalized.split('/').some((segment) => segment === '..');
}
