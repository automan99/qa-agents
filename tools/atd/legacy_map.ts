/**
 * legacy Case YAML 用例的确定性字段映射器。
 *
 * 设计依据：docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md
 *   §7.2 legacy-yaml 口径、§12.2（`atd_map_legacy_cases`）。
 *
 * 约束：
 * - 只应用显式映射文件里提供的字段，绝不编造语义数据。
 * - 只填充缺失或为空的顶层字段；已有非空值不覆盖，记入 `skipped_fields`。
 * - 只有全部用例都具备 `requirement_ids`、`test_point_ids`、`design_method`、
 *   `test_data` 时，才把 `publish_eligible` 置为 true。
 * - 同一映射重复应用得到相同字段与相同的 `publish_eligible`。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

import {
  deepCopyPreservingNumbers,
  isDict,
  loadJson,
  pyJsonDumps,
  sha256File,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { ENVELOPE_FIELDS } from './lifecycle.js';

export const MAPPER_VERSION = '1.0.0';

export interface MapLegacyCasesOptions {
  runDir: string;
  /** JSON 或 YAML 映射文件。 */
  mappingPath: string;
  /** 默认 false（dry-run，只计算不落盘）。 */
  apply?: boolean;
}

export interface MapLegacyCasesResult {
  mappingReportPath: string;
  mappingReport: Record<string, unknown>;
  publishEligible: boolean;
  applied: boolean;
}

type Dict = Record<string, unknown>;

/** 映射文件允许填充的 ATD 顶层字段。 */
const MAPPING_FIELDS = [
  'requirement_ids',
  'test_point_ids',
  'design_method',
  'test_data',
] as const;

type MappingField = (typeof MAPPING_FIELDS)[number];

const MAPPING_FIELD_SET = new Set<string>(MAPPING_FIELDS);

/** 判定发布资格时要求的字段。 */
const ELIGIBILITY_FIELDS: MappingField[] = [
  'requirement_ids',
  'test_point_ids',
  'design_method',
  'test_data',
];

interface MappingEntry {
  case_id: string;
  fields: Partial<Record<MappingField, unknown>>;
}

/* ------------------------------------------------------------------ */
/* 通用辅助                                                            */
/* ------------------------------------------------------------------ */

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** 字段是否已有“非空”值（null/undefined/空串/空数组/空对象视为空）。 */
function isPresent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

/** 满足 ATD 语义要求的值：字符串非空，数组非空。 */
function hasFieldValue(testCase: Dict, field: MappingField): boolean {
  const value = testCase[field];
  if (field === 'design_method') {
    return typeof value === 'string' && value.trim() !== '';
  }
  return Array.isArray(value) && value.length > 0;
}

function stringListOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function filterUnresolved(value: unknown, remove: Set<string>): string[] {
  return stringListOf(value).filter((field) => !remove.has(field));
}

/** 计算 `case_import.ts` 风格的 content_hash：排除信封字段后按 key 排序序列化。 */
function hashedPayload(artifact: Dict): Dict {
  const payload = deepCopyPreservingNumbers(artifact) as Dict;
  for (const key of ENVELOPE_FIELDS) delete payload[key];
  // applied_at 是记账时间，不是语义内容；重复 apply 不应改变 import-report 的 content_hash。
  if (isDict(payload['legacy_mapping'])) {
    delete payload['legacy_mapping']['applied_at'];
  }
  return payload;
}

function contentHashOf(payload: Dict): string {
  return sha256Text(pyJsonDumps(payload, { sortKeys: true }));
}

/* ------------------------------------------------------------------ */
/* 读取映射文件                                                        */
/* ------------------------------------------------------------------ */

function parseMappingFile(path: string): Dict {
  if (!existsSync(path)) {
    throw new ValueError(`映射文件不存在：${path}`);
  }
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ValueError(`无法读取映射文件：${path}（${messageOf(error)}）`);
  }
  const lower = path.toLowerCase();
  let parsed: unknown;
  try {
    if (lower.endsWith('.json')) {
      parsed = JSON.parse(text);
    } else if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
      parsed = parseYaml(text);
    } else {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = parseYaml(text);
      }
    }
  } catch (error) {
    throw new ValueError(`映射文件无法解析：${path}（${messageOf(error)}）`);
  }
  if (!isDict(parsed)) {
    throw new ValueError(`映射文件根节点必须是对象：${path}`);
  }
  return parsed;
}

function validateStringArray(
  value: unknown,
  context: string,
): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValueError(`${context} 必须是非空字符串数组`);
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ValueError(`${context} 必须是非空字符串数组`);
    }
    out.push(item);
  }
  return out;
}

function validateTestData(value: unknown, context: string): Dict[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValueError(`${context} 必须是非空对象数组`);
  }
  return value.map((item, index) => {
    if (!isDict(item) || Object.keys(item).length === 0) {
      throw new ValueError(`${context}[${index}] 必须是非空对象`);
    }
    return deepCopyPreservingNumbers(item) as Dict;
  });
}

function validateEntry(
  raw: unknown,
  index: number,
): MappingEntry {
  const context = `mapping.cases[${index}]`;
  if (!isDict(raw)) {
    throw new ValueError(`${context} 必须是对象`);
  }
  const caseId = nonEmptyString(raw['case_id']);
  if (caseId === null) {
    throw new ValueError(`${context}.case_id 必须是非空字符串`);
  }
  for (const key of Object.keys(raw)) {
    if (key === 'case_id') continue;
    if (!MAPPING_FIELD_SET.has(key)) {
      throw new ValueError(`${context} 含不支持的字段：${key}`);
    }
  }
  const fields: Partial<Record<MappingField, unknown>> = {};
  if ('requirement_ids' in raw) {
    fields.requirement_ids = validateStringArray(
      raw['requirement_ids'],
      `${context}.requirement_ids`,
    );
  }
  if ('test_point_ids' in raw) {
    fields.test_point_ids = validateStringArray(
      raw['test_point_ids'],
      `${context}.test_point_ids`,
    );
  }
  if ('design_method' in raw) {
    const designMethod = nonEmptyString(raw['design_method']);
    if (designMethod === null) {
      throw new ValueError(`${context}.design_method 必须是非空字符串`);
    }
    fields.design_method = designMethod;
  }
  if ('test_data' in raw) {
    fields.test_data = validateTestData(raw['test_data'], `${context}.test_data`);
  }
  return { case_id: caseId, fields };
}

function loadMappingEntries(mappingPath: string): MappingEntry[] {
  const mapping = parseMappingFile(mappingPath);
  const rawCases = mapping['cases'];
  if (!Array.isArray(rawCases)) {
    throw new ValueError(`映射文件缺少 cases 数组：${mappingPath}`);
  }
  const entries = rawCases.map((raw, index) => validateEntry(raw, index));
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.case_id)) {
      throw new ValueError(`映射文件包含重复的 case_id：${entry.case_id}`);
    }
    seen.add(entry.case_id);
  }
  entries.sort((a, b) => a.case_id.localeCompare(b.case_id));
  return entries;
}

/* ------------------------------------------------------------------ */
/* 主导出                                                              */
/* ------------------------------------------------------------------ */

function loadArtifact(path: string, label: string): Dict {
  try {
    return loadJson(path);
  } catch (error) {
    throw new ValueError(`${label} 无法解析：${path}（${messageOf(error)}）`);
  }
}

function envelopeString(artifact: Dict, key: string): string {
  const value = nonEmptyString(artifact[key]);
  if (value === null) {
    throw new ValueError(`运行产物缺少 ${key}：${String(artifact['artifact_type'])}`);
  }
  return value;
}

function sourceRefsOf(importReport: Dict, testCaseIr: Dict, mappingPath: string): Dict[] {
  for (const candidate of [importReport['source_refs'], testCaseIr['source_refs']]) {
    if (Array.isArray(candidate) && candidate.length > 0) {
      return deepCopyPreservingNumbers(candidate) as Dict[];
    }
  }
  return [{ source: 'legacy-mapping', path: mappingPath }];
}

function completeCase(testCase: Dict): boolean {
  return ELIGIBILITY_FIELDS.every((field) => hasFieldValue(testCase, field));
}

export function mapLegacyCases(
  options: MapLegacyCasesOptions,
): MapLegacyCasesResult {
  if (typeof options.runDir !== 'string' || options.runDir === '') {
    throw new ValueError('runDir 不能为空');
  }
  if (typeof options.mappingPath !== 'string' || options.mappingPath === '') {
    throw new ValueError('mappingPath 不能为空');
  }

  const runDir = options.runDir;
  const mappingPath = options.mappingPath;
  const apply = options.apply === true;
  const caseIrPath = join(runDir, 'artifacts', 'test-case-ir.json');
  const importReportPath = join(runDir, 'artifacts', 'import-report-ir.json');
  const mappingReportPath = join(runDir, 'artifacts', 'legacy-mapping-ir.json');

  if (!existsSync(caseIrPath)) {
    throw new ValueError(`运行缺少 test-case-ir.json：${caseIrPath}`);
  }
  if (!existsSync(importReportPath)) {
    throw new ValueError(`运行缺少 import-report-ir.json：${importReportPath}`);
  }

  const testCaseIr = loadArtifact(caseIrPath, 'test-case-ir.json');
  const importReport = loadArtifact(importReportPath, 'import-report-ir.json');
  const rawTestCases = testCaseIr['test_cases'];
  if (!Array.isArray(rawTestCases)) {
    throw new ValueError(`test-case-ir.json 缺少 test_cases 数组：${caseIrPath}`);
  }
  const testCases = rawTestCases as Dict[];
  const casesById = new Map<string, Dict>();
  for (const testCase of testCases) {
    if (!isDict(testCase)) continue;
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId !== null) casesById.set(caseId, testCase);
  }

  const entries = loadMappingEntries(mappingPath);
  const unknownIds = entries
    .filter((entry) => !casesById.has(entry.case_id))
    .map((entry) => entry.case_id);
  if (unknownIds.length > 0) {
    throw new ValueError(`映射包含运行中不存在的 case_id：${unknownIds.join(', ')}`);
  }

  const reportFiles = Array.isArray(importReport['files'])
    ? (importReport['files'] as Dict[])
    : [];
  const importUnresolved = Array.isArray(importReport['unresolved'])
    ? (importReport['unresolved'] as Dict[])
    : [];

  const resolvedByCase = new Map<string, Set<string>>();
  const caseReports: Dict[] = [];

  for (const entry of entries) {
    const testCase = casesById.get(entry.case_id) as Dict;
    const appliedFields: string[] = [];
    const skippedFields: string[] = [];
    const resolvedFields = new Set<string>();

    for (const field of MAPPING_FIELDS) {
      if (!(field in entry.fields)) continue;
      if (isPresent(testCase[field])) {
        // 已有非空值：不覆盖，交给人工处理冲突。
        skippedFields.push(field);
      } else {
        testCase[field] = deepCopyPreservingNumbers(entry.fields[field]);
        appliedFields.push(field);
      }
      if (hasFieldValue(testCase, field)) resolvedFields.add(field);
    }

    const remaining = filterUnresolved(testCase['unresolved_fields'], resolvedFields);
    if (remaining.length > 0) {
      testCase['unresolved_fields'] = remaining;
    } else {
      delete testCase['unresolved_fields'];
    }

    const fileEntry = reportFiles.find(
      (candidate) =>
        candidate['case_id'] === entry.case_id &&
        candidate['status'] !== 'ambiguous' &&
        candidate['status'] !== 'skipped',
    );
    if (fileEntry !== undefined) {
      const next = filterUnresolved(fileEntry['unresolved_fields'], resolvedFields);
      fileEntry['unresolved_fields'] = next;
      if (next.length === 0) fileEntry['status'] = 'mapped';
      const mappedFields = stringListOf(fileEntry['mapped_fields']);
      for (const field of appliedFields) {
        if (!mappedFields.includes(field)) mappedFields.push(field);
      }
      fileEntry['mapped_fields'] = mappedFields;
    }

    resolvedByCase.set(entry.case_id, resolvedFields);
    caseReports.push({
      case_id: entry.case_id,
      applied_fields: appliedFields,
      skipped_fields: skippedFields,
      remaining_unresolved: stringListOf(testCase['unresolved_fields']),
    });
  }

  const updatedUnresolved = importUnresolved.filter((item) => {
    const caseId = item['case_id'];
    const field = item['field'];
    if (typeof caseId !== 'string' || typeof field !== 'string') return true;
    const resolved = resolvedByCase.get(caseId);
    return !(resolved !== undefined && resolved.has(field));
  });
  importReport['unresolved'] = updatedUnresolved;
  if (isDict(importReport['summary'])) {
    importReport['summary']['unresolved'] = reportFiles.filter((entry) => {
      if (!Array.isArray(entry['unresolved_fields'])) return false;
      return (entry['unresolved_fields'] as unknown[]).length > 0;
    }).length;
  }

  const incomplete: string[] = [];
  for (const [caseId, testCase] of casesById) {
    if (!completeCase(testCase)) incomplete.push(caseId);
  }
  const publishEligible = testCases.length > 0 && incomplete.length === 0;

  const mappingHash = sha256File(mappingPath);
  const appliedAt = utcNow();
  importReport['publish_eligible'] = publishEligible;
  importReport['legacy_mapping'] = {
    status: publishEligible ? 'complete' : 'partial',
    mapping_file: mappingPath,
    mapping_hash: mappingHash,
    applied_at: appliedAt,
  };
  importReport['content_hash'] = contentHashOf(hashedPayload(importReport));

  // 用例 IR 同步发布资格，并按 case_import 的口径重算内容哈希。
  testCaseIr['publish_eligible'] = publishEligible;
  testCaseIr['content_hash'] = sha256Text(
    pyJsonDumps(testCases, { sortKeys: true }),
  );

  const summary = {
    total_cases: testCases.length,
    mapped: testCases.length - incomplete.length,
    partial: incomplete.length,
    unknown: 0,
  };

  const reportCore: Dict = {
    mapping_id: `LM-${mappingHash.slice('sha256:'.length, 'sha256:'.length + 12)}`,
    run_dir: runDir,
    mapping_file: mappingPath,
    mapping_hash: mappingHash,
    applied: apply,
    summary,
    cases: caseReports,
    publish_eligible: publishEligible,
  };
  const reportHash = contentHashOf(reportCore);
  const mappingReport: Dict = {
    artifact_id: `LMIR-${reportHash.slice('sha256:'.length, 'sha256:'.length + 12)}`,
    artifact_type: 'legacy_mapping_ir',
    schema_version: '1.0',
    project_id: envelopeString(importReport, 'project_id'),
    task_id: envelopeString(importReport, 'task_id'),
    source_refs: sourceRefsOf(importReport, testCaseIr, mappingPath),
    created_by: 'legacy-map',
    created_at: utcNow(),
    version: 1,
    content_hash: reportHash,
    status: 'draft',
    quality_status: 'pending',
    ...reportCore,
  };

  if (apply) {
    writeJsonAtomic(caseIrPath, testCaseIr);
    writeJsonAtomic(importReportPath, importReport);
    writeJsonAtomic(mappingReportPath, mappingReport);
  }

  return {
    mappingReportPath,
    mappingReport,
    publishEligible,
    applied: apply,
  };
}
