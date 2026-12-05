/**
 * 从已批准的 test-case-ir 确定性推导 automation-design-ir，并播种 keyword-ir。
 *
 * 本切片只做“设计侧”推导：能力推断、用例绑定、关键字播种和 E-G1 门禁，
 * 不规划代码、不生成脚手架、不执行。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

import {
  canonicalJson,
  isDict,
  loadJson,
  parseJson,
  pyStr,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';

export interface DeriveAutomationDesignOptions {
  runDir: string;
  projectId: string;
  taskId?: string;
  /** 可选显式 Interface IR 路径；否则发现 artifacts/interface-ir-*.json。 */
  interfacePath?: string;
  /** 可选关键字注册表 JSON：{ keywords: [...] } 或裸数组。 */
  keywordRegistryPath?: string;
  /** 是否写入产物；默认 true。 */
  apply?: boolean;
}

export interface DeriveAutomationDesignResult {
  designPath: string;
  keywordPath: string;
  design: Record<string, unknown>;
  keywordIr: Record<string, unknown>;
}

export interface AutomationGateResult {
  gate: 'E-G1';
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
}

type Dict = Record<string, unknown>;

interface InterfaceRecord {
  id?: string;
  path: string;
  method: string;
  operation_id?: string;
  source_doc?: string;
}

interface KeywordRecord {
  keyword_id: string;
  signature?: string;
  path: string;
  namespace?: string;
  status?: string;
  implementation_hash?: string;
  source_refs: unknown[];
}

interface CapabilityAggregate {
  kind: string;
  legacy_id: string;
  case_ids: Set<string>;
  interface_refs: Map<string, Dict>;
  keyword?: KeywordRecord;
  name_hint?: string;
  reasons: Set<string>;
}

interface BindingDraft {
  case_id: string;
  section: string;
  step_index: number;
  cap_key: string;
}

const SECTION_DEFINITIONS: Array<{ section: string; defaultKind: string }> = [
  { section: 'preconditions', defaultKind: 'ENV' },
  { section: 'steps', defaultKind: 'OPS' },
  { section: 'postconditions', defaultKind: 'CHK' },
];

const PREFIX_KINDS: Record<string, string> = {
  ENV: 'ENV',
  DATA: 'DATA',
  OPS: 'OPS',
  CHK: 'CHK',
  FI: 'FI',
  CLN: 'CLN',
};

const BINDING_ITEM_RE = /^\s*(\d+)\.\s*(\S+)\s*$/;
const HASH_PREFIX = 'sha256:';

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  const text = asString(value);
  return text !== undefined && text.length > 0 ? text : undefined;
}

function hashKey(value: unknown): string {
  const digest = sha256Text(canonicalJson(value));
  return digest.slice(HASH_PREFIX.length, HASH_PREFIX.length + 12);
}

/** 对产物内容做确定性哈希：排除 content_hash 与易变时间字段。 */
function deterministicHash(artifact: Dict): string {
  const copy = JSON.parse(JSON.stringify(artifact)) as Dict;
  delete copy['content_hash'];
  delete copy['created_at'];
  delete copy['generated_at'];
  return sha256Text(canonicalJson(copy));
}

function relPosix(root: string, path: string): string {
  return relative(root, path).split(sep).join('/');
}

function aggKey(kind: string, legacyId: string): string {
  return `${kind}\u0000${legacyId}`;
}

function ensureAggregate(
  aggregates: Map<string, CapabilityAggregate>,
  kind: string,
  legacyId: string,
): CapabilityAggregate {
  const key = aggKey(kind, legacyId);
  let aggregate = aggregates.get(key);
  if (!aggregate) {
    aggregate = {
      kind,
      legacy_id: legacyId,
      case_ids: new Set<string>(),
      interface_refs: new Map<string, Dict>(),
      reasons: new Set<string>(),
    };
    aggregates.set(key, aggregate);
  }
  return aggregate;
}

function kindForLegacyId(legacyId: string, fallback: string): string {
  const match = /^([A-Z]+)-/.exec(legacyId);
  if (match) {
    const kind = PREFIX_KINDS[match[1]];
    if (kind) return kind;
  }
  return fallback;
}

function parseBindingItem(value: unknown): { index: number; legacyId: string } | null {
  if (typeof value !== 'string') return null;
  const match = BINDING_ITEM_RE.exec(value);
  if (!match) return null;
  const index = Number(match[1]);
  if (!Number.isInteger(index) || index <= 0) return null;
  return { index, legacyId: match[2] };
}

function bindingGroups(
  value: unknown,
): Array<{ section: string; defaultKind: string; items: unknown[] }> | null {
  if (!isDict(value)) return null;
  const groups: Array<{ section: string; defaultKind: string; items: unknown[] }> = [];
  for (const { section, defaultKind } of SECTION_DEFINITIONS) {
    const items = value[section];
    if (Array.isArray(items)) {
      groups.push({ section, defaultKind, items });
    }
  }
  return groups.length > 0 ? groups : null;
}

function loadInterfaces(
  runDir: string,
  interfacePath?: string,
): { records: InterfaceRecord[]; files: string[] } {
  const files: string[] = [];
  if (interfacePath) {
    files.push(interfacePath);
  } else {
    const directory = join(runDir, 'artifacts');
    if (existsSync(directory) && statSync(directory).isDirectory()) {
      const names = readdirSync(directory).sort();
      for (const name of names) {
        if (name.startsWith('interface-ir') && name.endsWith('.json')) {
          files.push(join(directory, name));
        }
      }
    }
  }

  const records: InterfaceRecord[] = [];
  const seen = new Set<string>();
  const loadedFiles: string[] = [];

  for (const file of files) {
    let data: Dict;
    try {
      data = loadJson(file);
    } catch {
      continue;
    }
    const interfaces = data['interfaces'];
    if (!Array.isArray(interfaces)) continue;
    loadedFiles.push(file);
    const doc = basename(file);
    for (const item of interfaces) {
      if (!isDict(item)) continue;
      const path = nonEmptyString(item['path']);
      const method = nonEmptyString(item['method']);
      if (!path || !method) continue;
      const id = nonEmptyString(item['id']);
      const operationId = nonEmptyString(item['operation_id']);
      const key = `${id ?? ''}\u0000${method}\u0000${path}\u0000${operationId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push({
        id,
        path,
        method,
        operation_id: operationId,
        source_doc: doc,
      });
    }
  }

  return { records, files: loadedFiles };
}

function loadKeywordRegistry(path?: string): KeywordRecord[] {
  if (!path || !existsSync(path)) return [];
  let parsed: unknown;
  try {
    parsed = parseJson(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ValueError(`无法读取关键字注册表：${path}：${String(error)}`);
  }
  let list: unknown;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (isDict(parsed)) {
    list = parsed['keywords'];
  }
  if (!Array.isArray(list)) {
    throw new ValueError(`关键字注册表必须是数组或包含 keywords 数组的对象：${path}`);
  }

  const records: KeywordRecord[] = [];
  for (const item of list) {
    if (!isDict(item)) continue;
    const keywordId = nonEmptyString(item['keyword_id']);
    const keywordPath = nonEmptyString(item['path']);
    if (!keywordId || !keywordPath) continue;
    const sourceRefs = Array.isArray(item['source_refs']) ? item['source_refs'] : [];
    records.push({
      keyword_id: keywordId,
      signature: nonEmptyString(item['signature']),
      path: keywordPath,
      namespace: nonEmptyString(item['namespace']),
      status: nonEmptyString(item['status']),
      implementation_hash: nonEmptyString(item['implementation_hash']),
      source_refs: sourceRefs,
    });
  }
  return records;
}

function keywordSignatureName(signature?: string): string | undefined {
  if (!signature) return undefined;
  const match = /\bdef\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(signature);
  return match ? match[1] : undefined;
}

function matchKeyword(
  keywords: KeywordRecord[],
  legacyId: string,
): KeywordRecord | undefined {
  return keywords.find((keyword) => {
    if (keyword.keyword_id === legacyId) return true;
    if (keyword.path === legacyId) return true;
    const base = basename(keyword.path).replace(/\.py$/, '');
    if (base === legacyId) return true;
    return keywordSignatureName(keyword.signature) === legacyId;
  });
}

function collectCaseInterfaceRefs(testCase: Dict): Dict[] {
  const refs = testCase['interface_refs'];
  if (!Array.isArray(refs)) return [];
  return refs.filter(isDict).filter((ref) => {
    return (
      nonEmptyString(ref['operation_id']) !== undefined ||
      nonEmptyString(ref['path']) !== undefined ||
      nonEmptyString(ref['method']) !== undefined
    );
  });
}

function refMatchesInterface(ref: Dict, record: InterfaceRecord): boolean {
  const operationId = nonEmptyString(ref['operation_id']);
  if (operationId) return record.operation_id === operationId;
  const path = nonEmptyString(ref['path']);
  const method = nonEmptyString(ref['method']);
  if (path && method) return record.path === path && record.method === method;
  if (path) return record.path === path;
  if (method) return record.method === method;
  return false;
}

function refFromInterface(record: InterfaceRecord): Dict {
  const ref: Dict = { method: record.method, path: record.path };
  if (record.operation_id) ref['operation_id'] = record.operation_id;
  if (record.source_doc) ref['source_doc'] = record.source_doc;
  return ref;
}

function refKey(ref: Dict): string {
  return [
    nonEmptyString(ref['operation_id']) ?? '',
    nonEmptyString(ref['method']) ?? '',
    nonEmptyString(ref['path']) ?? '',
    nonEmptyString(ref['source_doc']) ?? '',
  ].join('\u0000');
}

function compareRefs(a: Dict, b: Dict): number {
  return refKey(a).localeCompare(refKey(b));
}

/** 命中用例级 interface_refs；若无命中，再按 operation_id/id 等于 legacy_id 兜底。 */
function resolveInterfaceRefs(
  legacyId: string,
  caseRefs: Dict[],
  interfaces: InterfaceRecord[],
): Dict[] {
  const matched = new Map<string, Dict>();
  const push = (ref: Dict): void => {
    const key = refKey(ref);
    if (!matched.has(key)) matched.set(key, ref);
  };

  for (const ref of caseRefs) {
    for (const record of interfaces) {
      if (refMatchesInterface(ref, record)) push(refFromInterface(record));
    }
  }

  if (matched.size === 0) {
    for (const record of interfaces) {
      if (record.operation_id === legacyId || record.id === legacyId) {
        push(refFromInterface(record));
      }
    }
  }

  return [...matched.values()].sort(compareRefs);
}

/** 把单个用例级 ref 解析为 Interface IR 记录；未命中时保留输入本身。 */
function resolveSingleRef(ref: Dict, interfaces: InterfaceRecord[]): Dict {
  for (const record of interfaces) {
    if (refMatchesInterface(ref, record)) return refFromInterface(record);
  }
  const output: Dict = {};
  const operationId = nonEmptyString(ref['operation_id']);
  const method = nonEmptyString(ref['method']);
  const path = nonEmptyString(ref['path']);
  const sourceDoc = nonEmptyString(ref['source_doc']);
  if (operationId) output['operation_id'] = operationId;
  if (method) output['method'] = method;
  if (path) output['path'] = path;
  if (sourceDoc) output['source_doc'] = sourceDoc;
  return output;
}

function refName(ref: Dict): string {
  const operationId = nonEmptyString(ref['operation_id']);
  if (operationId) return operationId;
  const method = nonEmptyString(ref['method']);
  const path = nonEmptyString(ref['path']);
  if (method && path) return `${method} ${path}`;
  return path ?? method ?? 'interface';
}

function implementationStatus(
  refs: Dict[],
  aggregate: CapabilityAggregate,
): string {
  if (refs.length > 0) return 'available';
  const keyword = aggregate.keyword;
  if (keyword) {
    const status = keyword.status;
    if (status === 'implemented' || status === 'verified') return 'available';
    if (
      status === undefined ||
      status === '' ||
      status === 'missing' ||
      status === 'scaffolded'
    ) {
      return 'to_wrap';
    }
  }
  return 'to_develop';
}

function defaultCapabilityName(
  aggregate: CapabilityAggregate,
  refs: Dict[],
): string {
  if (refs.length > 0) {
    const first = refs[0];
    const operationId = nonEmptyString(first['operation_id']);
    if (operationId) return operationId;
    const name = refName(first);
    if (name) return name;
  }
  return aggregate.legacy_id;
}

function sourceRef(
  runDir: string,
  source: string,
  path: string,
): Dict {
  return { source, path: relPosix(runDir, path) };
}

function buildKeywordUsage(
  capabilities: Dict[],
): Map<string, Set<string>> {
  const usage = new Map<string, Set<string>>();
  for (const capability of capabilities) {
    const keywordRef = nonEmptyString(capability['keyword_ref']);
    if (!keywordRef) continue;
    const caseIds = capability['case_ids'];
    let bucket = usage.get(keywordRef);
    if (!bucket) {
      bucket = new Set<string>();
      usage.set(keywordRef, bucket);
    }
    if (Array.isArray(caseIds)) {
      for (const caseId of caseIds) {
        if (typeof caseId === 'string' && caseId) bucket.add(caseId);
      }
    }
  }
  return usage;
}

/**
 * 从 test-case-ir 确定性推导 automation-design-ir 与 keyword-ir 种子。
 *
 * 依赖确定性的输入：用例绑定文本、Interface IR 和可选关键字注册表。
 * 不臆造 interface_refs 或关键字实现。
 */
export function deriveAutomationDesign(
  options: DeriveAutomationDesignOptions,
): DeriveAutomationDesignResult {
  const runDir = options.runDir;
  const projectId = options.projectId;
  const taskId = options.taskId ?? projectId;
  const apply = options.apply !== false;
  const createdAt = utcNow();

  const caseIrPath = join(runDir, 'artifacts', 'test-case-ir.json');
  if (!existsSync(caseIrPath) || !statSync(caseIrPath).isFile()) {
    throw new ValueError(`缺少 test-case-ir：${caseIrPath}`);
  }
  const caseIr = loadJson(caseIrPath);
  const rawCases = caseIr['test_cases'];
  if (!Array.isArray(rawCases)) {
    throw new ValueError('test-case-ir 缺少 test_cases 数组');
  }
  const testCases = rawCases.filter(isDict);

  const { records: interfaces, files: interfaceFiles } = loadInterfaces(
    runDir,
    options.interfacePath,
  );
  const keywords = loadKeywordRegistry(options.keywordRegistryPath);

  const aggregates = new Map<string, CapabilityAggregate>();
  const bindingsDraft: BindingDraft[] = [];
  const caseDispositions: Dict[] = [];
  const unresolved: Dict[] = [];

  for (const testCase of testCases) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (!caseId) continue;

    const caseRefs = collectCaseInterfaceRefs(testCase);
    const groups = bindingGroups(testCase['automation_bindings']);
    let produced = false;

    if (groups) {
      for (const { section, defaultKind, items } of groups) {
        for (const item of items) {
          const parsed = parseBindingItem(item);
          if (!parsed) continue;
          const kind = kindForLegacyId(parsed.legacyId, defaultKind);
          const key = aggKey(kind, parsed.legacyId);
          const aggregate = ensureAggregate(aggregates, kind, parsed.legacyId);
          aggregate.case_ids.add(caseId);

          const refs = resolveInterfaceRefs(parsed.legacyId, caseRefs, interfaces);
          for (const ref of refs) {
            aggregate.interface_refs.set(refKey(ref), ref);
          }

          const keyword = matchKeyword(keywords, parsed.legacyId);
          if (keyword) {
            aggregate.keyword = keyword;
            aggregate.case_ids.add(caseId);
          }

          bindingsDraft.push({
            case_id: caseId,
            section,
            step_index: parsed.index,
            cap_key: key,
          });
          produced = true;
        }
      }
    }

    if (!produced && caseRefs.length > 0) {
      let position = 0;
      for (const caseRef of caseRefs) {
        const resolved = resolveSingleRef(caseRef, interfaces);
        // 不为缺失 method/path 的输入编造接口字段。
        if (!nonEmptyString(resolved['method']) || !nonEmptyString(resolved['path'])) {
          continue;
        }
        position += 1;
        const name = refName(resolved);
        const kind = 'OPS';
        const key = aggKey(kind, name);
        const aggregate = ensureAggregate(aggregates, kind, name);
        aggregate.name_hint = name;
        aggregate.case_ids.add(caseId);
        aggregate.interface_refs.set(refKey(resolved), resolved);
        bindingsDraft.push({
          case_id: caseId,
          section: 'steps',
          step_index: position,
          cap_key: key,
        });
        produced = true;
      }
    }

    if (!produced) {
      const kind = 'OPS';
      const legacyId = caseId;
      const aggregate = ensureAggregate(aggregates, kind, legacyId);
      aggregate.name_hint = `case ${caseId}`;
      aggregate.case_ids.add(caseId);
      aggregate.reasons.add('no_automation_binding');
      // 手工用例没有自动化绑定：不生成 binding，由 manual 处置承载。
      unresolved.push({
        case_id: caseId,
        reason: 'missing_automation_binding',
        detail: `用例 ${caseId} 既没有 automation_bindings，也没有可用的 interface_refs`,
      });
      caseDispositions.push({
        case_id: caseId,
        disposition: 'manual',
        reason: 'missing_automation_binding',
      });
      continue;
    }

    caseDispositions.push({ case_id: caseId, disposition: 'auto' });
  }

  const capabilities: Dict[] = [];
  const capabilityIdByKey = new Map<string, string>();
  for (const [key, aggregate] of aggregates) {
    const caseIds = [...aggregate.case_ids].sort();
    const capabilityId =
      `AUTO-${aggregate.kind}-` +
      hashKey({
        kind: aggregate.kind,
        legacy_id: aggregate.legacy_id,
        case_ids: caseIds,
      });
    capabilityIdByKey.set(key, capabilityId);

    const refs = [...aggregate.interface_refs.values()].sort(compareRefs);
    const capability: Dict = {
      capability_id: capabilityId,
      legacy_id: aggregate.legacy_id,
      kind: aggregate.kind,
      name: aggregate.name_hint ?? defaultCapabilityName(aggregate, refs),
      interface_refs: refs,
      keyword_ref: aggregate.keyword ? aggregate.keyword.keyword_id : null,
      implementation_status: implementationStatus(refs, aggregate),
      source_refs: [],
      case_ids: caseIds,
    };
    if (aggregate.reasons.size > 0) {
      capability['reason'] = [...aggregate.reasons].sort().join('; ');
    }
    capabilities.push(capability);
  }
  capabilities.sort((a, b) => {
    const kindCompare = String(a['kind']).localeCompare(String(b['kind']));
    if (kindCompare !== 0) return kindCompare;
    return String(a['legacy_id']).localeCompare(String(b['legacy_id']));
  });

  const seenBindings = new Set<string>();
  const bindings: Dict[] = [];
  for (const draft of bindingsDraft) {
    const capabilityId = capabilityIdByKey.get(draft.cap_key);
    if (!capabilityId) continue;
    const dedupeKey = [
      draft.case_id,
      draft.section,
      draft.step_index,
      draft.cap_key,
    ].join('\u0000');
    if (seenBindings.has(dedupeKey)) continue;
    seenBindings.add(dedupeKey);
    bindings.push({
      case_id: draft.case_id,
      section: draft.section,
      step_index: draft.step_index,
      capability_ids: [capabilityId],
    });
  }

  const designSourceRefs: Dict[] = [sourceRef(runDir, 'test-case-ir', caseIrPath)];
  for (const file of interfaceFiles) {
    designSourceRefs.push(sourceRef(runDir, 'interface-ir', file));
  }
  if (options.keywordRegistryPath) {
    designSourceRefs.push(
      sourceRef(runDir, 'keyword-registry', options.keywordRegistryPath),
    );
  }

  const designDigest = hashKey({
    project_id: projectId,
    task_id: taskId,
    test_case_ir_hash:
      typeof caseIr['content_hash'] === 'string' ? caseIr['content_hash'] : null,
    interfaces: interfaces.map((record) => [
      record.id ?? null,
      record.method,
      record.path,
      record.operation_id ?? null,
    ]),
    keyword_ids: keywords.map((keyword) => keyword.keyword_id),
  });

  const design: Dict = {
    artifact_id: `AUTOIR-${designDigest}`,
    artifact_type: 'automation_design_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: designSourceRefs,
    created_by: 'automation-design',
    created_at: createdAt,
    version: 1,
    content_hash: '',
    status: 'draft',
    quality_status: 'pending',
    capabilities,
    bindings,
    case_dispositions: caseDispositions,
    unresolved,
  };
  design['content_hash'] = deterministicHash(design);

  const keywordUsage = buildKeywordUsage(capabilities);
  const keywordEntries: Dict[] = [];
  for (const keyword of keywords) {
    const entry: Dict = {
      keyword_id: keyword.keyword_id,
      path: keyword.path,
      origin: 'existing',
      case_ids: [...(keywordUsage.get(keyword.keyword_id) ?? new Set<string>())].sort(),
      source_refs: keyword.source_refs,
    };
    if (keyword.signature !== undefined) entry['signature'] = keyword.signature;
    if (keyword.namespace !== undefined) entry['namespace'] = keyword.namespace;
    if (keyword.status !== undefined) entry['status'] = keyword.status;
    if (keyword.implementation_hash !== undefined) {
      entry['implementation_hash'] = keyword.implementation_hash;
    }
    keywordEntries.push(entry);
  }
  keywordEntries.sort((a, b) =>
    String(a['keyword_id']).localeCompare(String(b['keyword_id'])),
  );

  const keywordDigest = hashKey({
    project_id: projectId,
    task_id: taskId,
    keyword_ids: keywordEntries.map((entry) => entry['keyword_id']),
  });

  const keywordIr: Dict = {
    artifact_id: `KWIR-${keywordDigest}`,
    artifact_type: 'keyword_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: designSourceRefs,
    created_by: 'automation-design',
    created_at: createdAt,
    version: 1,
    content_hash: '',
    status: 'draft',
    quality_status: 'pending',
    keywords: keywordEntries,
  };
  keywordIr['content_hash'] = deterministicHash(keywordIr);

  const designPath = join(runDir, 'artifacts', 'automation-design-ir.json');
  const keywordPath = join(runDir, 'artifacts', 'keyword-ir.json');
  if (apply) {
    writeJsonAtomic(designPath, design);
    writeJsonAtomic(keywordPath, keywordIr);
  }

  return { designPath, keywordPath, design, keywordIr };
}

function loadGateJson(path: string): Dict {
  return loadJson(path);
}

/**
 * 计算 E-G1 门禁结果。不写 gates/E-G1.json，由调用方负责落盘。
 */
export function checkAutomationDesignGate(runDir: string): AutomationGateResult {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const designPath = join(runDir, 'artifacts', 'automation-design-ir.json');
  const caseIrPath = join(runDir, 'artifacts', 'test-case-ir.json');

  if (!existsSync(designPath) || !statSync(designPath).isFile()) {
    return {
      gate: 'E-G1',
      status: 'fail',
      blockers: [`缺少 automation-design-ir：${designPath}`],
      warnings,
      checked_at: utcNow(),
    };
  }

  let design: Dict;
  let caseIr: Dict;
  try {
    design = loadGateJson(designPath);
  } catch (error) {
    return {
      gate: 'E-G1',
      status: 'fail',
      blockers: [`automation-design-ir 无法解析：${String(error)}`],
      warnings,
      checked_at: utcNow(),
    };
  }
  if (!existsSync(caseIrPath) || !statSync(caseIrPath).isFile()) {
    return {
      gate: 'E-G1',
      status: 'fail',
      blockers: [`缺少 test-case-ir：${caseIrPath}`],
      warnings,
      checked_at: utcNow(),
    };
  }
  try {
    caseIr = loadGateJson(caseIrPath);
  } catch (error) {
    return {
      gate: 'E-G1',
      status: 'fail',
      blockers: [`test-case-ir 无法解析：${String(error)}`],
      warnings,
      checked_at: utcNow(),
    };
  }

  const testCases = Array.isArray(caseIr['test_cases'])
    ? caseIr['test_cases'].filter(isDict)
    : [];
  const casesById = new Map<string, Dict>();
  for (const testCase of testCases) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId) casesById.set(caseId, testCase);
  }

  const bindings = Array.isArray(design['bindings'])
    ? design['bindings'].filter(isDict)
    : [];
  const capabilities = Array.isArray(design['capabilities'])
    ? design['capabilities'].filter(isDict)
    : [];
  const dispositions = Array.isArray(design['case_dispositions'])
    ? design['case_dispositions'].filter(isDict)
    : [];
  const unresolved = Array.isArray(design['unresolved'])
    ? design['unresolved'].filter(isDict)
    : [];

  const capabilityIds = new Set<string>();
  for (const capability of capabilities) {
    const capabilityId = nonEmptyString(capability['capability_id']);
    if (capabilityId) capabilityIds.add(capabilityId);
    if (capability['implementation_status'] === 'available') {
      const interfaceRefs = Array.isArray(capability['interface_refs'])
        ? capability['interface_refs']
        : [];
      const keywordRef = nonEmptyString(capability['keyword_ref']);
      if (interfaceRefs.length === 0 && !keywordRef) {
        blockers.push(
          `能力 ${capabilityId ?? '<unknown>'} 标记为 available，但没有 interface_refs 或 keyword_ref`,
        );
      }
    } else if (capability['implementation_status'] === 'to_develop') {
      warnings.push(
        `能力 ${capabilityId ?? '<unknown>'} 仍为 to_develop，需要后续开发实现`,
      );
    }
  }

  const boundCaseIds = new Set<string>();
  for (const binding of bindings) {
    const caseId = nonEmptyString(binding['case_id']);
    const caseCapabilities = Array.isArray(binding['capability_ids'])
      ? binding['capability_ids']
      : [];
    if (caseId) {
      if (!casesById.has(caseId)) {
        blockers.push(`binding 引用了不存在的用例 ${caseId}`);
      }
      if (caseCapabilities.length > 0) boundCaseIds.add(caseId);
    }
    for (const capabilityId of caseCapabilities) {
      const text = pyStr(capabilityId);
      if (!capabilityIds.has(text)) {
        blockers.push(`binding 引用了不存在的能力 ${text}`);
      }
    }
  }

  const manualCases = new Set<string>();
  for (const disposition of dispositions) {
    const caseId = nonEmptyString(disposition['case_id']);
    if (!caseId) continue;
    const kind = disposition['disposition'];
    const reason = nonEmptyString(disposition['reason']);
    if (kind === 'manual' || kind === 'not_applicable') {
      if (reason && reason.trim().length > 0) manualCases.add(caseId);
    }
  }

  for (const [caseId] of casesById) {
    if (!boundCaseIds.has(caseId) && !manualCases.has(caseId)) {
      blockers.push(
        `用例 ${caseId} 没有自动化能力绑定，也没有带原因的 manual/not_applicable 处置`,
      );
    }
  }

  for (const entry of unresolved) {
    const caseId = nonEmptyString(entry['case_id']);
    if (!caseId) continue;
    const testCase = casesById.get(caseId);
    if (!testCase) {
      blockers.push(`unresolved 引用了不存在的用例 ${caseId}`);
      continue;
    }
    const priority = testCase['priority'];
    const riskLevel = testCase['risk_level'];
    const highRisk =
      priority === 'P0' ||
      priority === 'P1' ||
      riskLevel === 'HIGH' ||
      riskLevel === 'CRITICAL';
    if (highRisk) {
      blockers.push(
        `高风险用例 ${caseId} 存在 unresolved：${pyStr(entry['reason'] ?? '')}`,
      );
    }
  }

  return {
    gate: 'E-G1',
    status: blockers.length === 0 ? 'pass' : 'fail',
    blockers,
    warnings,
    checked_at: utcNow(),
  };
}
