/**
 * G-C 三层覆盖台账：对每条覆盖义务计算 designed → automated → verified。
 *
 * 设计口径（设计文档 §6.9 / §10.1）：
 * - designed：覆盖义务是否被至少一条测试用例引用。
 * - automated：被引用用例是否同时出现在 automation-plan-ir 与 code-manifest
 *   中（清单条目需带非空 content_hash）。
 * - verified：在 automated 的前提下，最新一轮执行至少一条被引用用例通过，
 *   没有未处置的 failed/error，且没有 flaky 用例；环境失败必须由重试通过
 *   才能解除阻断。
 *
 * 台账完全由工具平面从既有产物推导，代理不得自报。
 */
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  canonicalJson,
  isDict,
  loadJson,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { collect_waivers, verify_waiver } from './waiver.js';

type Dict = Record<string, unknown>;

export interface BuildAutomationCoverageOptions {
  runDir: string;
  /**
   * 仅限测试/交付夹具：允许在缺少 coverage-obligation-ir 时把由 test-case-ir
   * 合成的义务登记为合法覆盖分母。该标记由工具写入 coverage IR，普通 CLI
   * 不暴露此开关，因此 `run.json.obligation_source='synthetic'` 不能自豁免。
   */
  allowSyntheticObligations?: boolean;
}

export interface BuildAutomationCoverageResult {
  reportPath: string;
  report: Record<string, unknown>;
}

const ARTIFACTS_DIR = 'artifacts';
const REPORT_NAME = 'automation-coverage-ir.json';

const TEST_CASE_FILE = 'test-case-ir.json';
const DESIGN_FILE = 'automation-design-ir.json';
const PLAN_FILE = 'automation-plan-ir.json';
const MANIFEST_FILE = 'code-manifest.json';
const OBLIGATION_FILE = 'coverage-obligation-ir.json';
const DISPOSITION_FILE = 'coverage-disposition-ir.json';
const EXECUTION_FILE = 'execution-report-ir.json';
const FLAKE_FILE = 'flake-report-ir.json';
const WAIVER_FILES = ['coverage-waiver.json', 'coverage-waiver-ir.json'] as const;
const WAIVER_ARTIFACT_KEYS = ['coverage_waiver', 'coverage_waiver_ir'] as const;
const LEDGER_KEY_ENV = 'ATD_LEDGER_KEY';

/** 可从 disposition IR 传播到 coverage IR 的人工证据字段。 */
export const COVERAGE_WAIVER_REF_KEYS = [
  'waiver',
  'waiver_id',
  'waiver_ref',
  'waiver_evidence',
] as const;
export const COVERAGE_MANUAL_EVIDENCE_KEYS = [
  'manual_evidence',
  'manual_execution',
  'human_evidence',
] as const;
export const COVERAGE_EVIDENCE_OWNER_KEYS = [
  'responsible_person',
  'residual_risk_owner',
  'manual_owner',
  'owner',
  'executed_by',
  'executor',
  'approved_by',
] as const;
export const COVERAGE_EVIDENCE_TIME_KEYS = [
  'executed_at',
  'manual_executed_at',
  'recorded_at',
  'approved_at',
  'timestamp',
  'at',
] as const;

const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
type RiskLevel = (typeof RISK_LEVELS)[number];

const RISK_BY_PRIORITY: Record<string, RiskLevel> = {
  P0: 'CRITICAL',
  P1: 'HIGH',
  P2: 'MEDIUM',
  P3: 'LOW',
};

const DISPOSITIONS = new Set([
  'covered',
  'point_covered',
  'not_applicable',
  'pending',
  'waived',
]);

/** 计算 content_hash 时排除的字段：自身哈希与易变时间。 */
const HASH_EXCLUDED_FIELDS = new Set([
  'content_hash',
  'created_at',
  'generated_at',
  'analyzed_at',
  'built_at',
  'checked_at',
]);

interface ObligationSeed {
  obligation_id: string;
  risk_level: RiskLevel;
  synthetic: boolean;
  case_ids: Set<string>;
}

interface ManifestArtifact {
  path: string;
  case_ids: Set<string>;
  has_content_hash: boolean;
}

interface ResultRow {
  case_id: string;
  status: string;
  failure_category: string | null;
  retry_of: string | null;
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function dictArray(value: unknown): Dict[] {
  return Array.isArray(value) ? value.filter(isDict) : [];
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function readJson(path: string): Dict {
  try {
    return loadJson(path);
  } catch (error) {
    if (error instanceof ValueError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new ValueError(`无法解析 JSON：${path}：${detail}`);
  }
}

function requireArtifact(runDir: string, name: string): Dict {
  const path = join(runDir, ARTIFACTS_DIR, name);
  if (!isFile(path)) {
    throw new ValueError(`缺少必需输入：${path}`);
  }
  return readJson(path);
}

function optionalArtifact(runDir: string, name: string): Dict | null {
  const path = join(runDir, ARTIFACTS_DIR, name);
  if (!isFile(path)) return null;
  return readJson(path);
}

function normalizeRisk(value: unknown): RiskLevel | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  return (RISK_LEVELS as readonly string[]).includes(upper)
    ? (upper as RiskLevel)
    : null;
}

/** 义务风险层（统一大写）；未知值返回空串。 */
export function coverageRiskLevel(obligation: Dict): string {
  return (
    normalizeRisk(obligation['risk_level']) ??
    normalizeRisk(obligation['risk']) ??
    ''
  );
}

function riskOfCase(testCase: Dict): RiskLevel {
  const explicit = normalizeRisk(testCase['risk_level']);
  if (explicit !== null) return explicit;
  const priority = nonEmptyString(testCase['priority']);
  if (priority !== null && RISK_BY_PRIORITY[priority] !== undefined) {
    return RISK_BY_PRIORITY[priority];
  }
  return 'MEDIUM';
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function stripHashFields(document: Dict): Dict {
  const out: Dict = {};
  for (const [key, value] of Object.entries(document)) {
    if (HASH_EXCLUDED_FIELDS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * 使用 coverage 模块自身的 content_hash 口径（去掉易变字段后规范化哈希）。
 * 供黄金参考与测试在修改产物（如 contract 归一化、批准状态）后重算。
 */
export function automationCoverageContentHash(report: Dict): string {
  return sha256Text(canonicalJson(stripHashFields(report)));
}

export interface AutomationCoverageIssue {
  code: string;
  detail?: string;
}

export interface ValidateAutomationCoverageOptions {
  /** 当前 code-manifest；显式传 null 视为缺失并阻断。 */
  manifest?: Dict | null;
  /** 当前 execution-report-ir；显式传 null 视为缺失并阻断。 */
  execution?: Dict | null;
  /** 设计期 coverage-obligation-ir；提供时要求义务 ID/风险层完全一致。 */
  obligationLedger?: Dict | null;
}

function manifestHashIndex(manifest: Dict): Map<string, boolean> {
  const index = new Map<string, boolean>();
  for (const artifact of dictArray(manifest['artifacts'])) {
    const path = nonEmptyString(artifact['path']);
    if (path === null) continue;
    index.set(path, nonEmptyString(artifact['content_hash']) !== null);
  }
  return index;
}

/**
 * 覆盖 IR 的义务集合必须与设计期台账一致：缺失、额外、降级风险层都阻断，
 * 防止实现者改写 coverage IR 后重算 summary/content_hash 绕过门禁。
 */
function obligationSetIssues(
  coverageObligations: Dict[],
  ledger: Dict,
): AutomationCoverageIssue[] {
  const issues: AutomationCoverageIssue[] = [];
  const ledgerById = new Map<string, string>();
  for (const row of dictArray(ledger['obligations'])) {
    const id = nonEmptyString(row['obligation_id']);
    if (id === null || ledgerById.has(id)) continue;
    ledgerById.set(id, normalizeRisk(row['risk_level']) ?? '');
  }
  const coverageById = new Map<string, string>();
  for (const row of coverageObligations) {
    const id = nonEmptyString(row['obligation_id']);
    if (id === null) continue;
    coverageById.set(id, normalizeRisk(row['risk_level']) ?? '');
  }

  for (const [id, risk] of ledgerById) {
    const actual = coverageById.get(id);
    if (actual === undefined) {
      issues.push({ code: `coverage_obligation_missing: ${id}` });
    } else if (risk === '' || actual !== risk) {
      issues.push({ code: `coverage_obligation_risk_mismatch: ${id}` });
    }
  }
  for (const id of coverageById.keys()) {
    if (!ledgerById.has(id)) {
      issues.push({ code: `coverage_obligation_unexpected: ${id}` });
    }
  }
  return issues;
}

/** run_id -> 该轮通过的 case_id 集合。 */
function passedResultIndex(execution: Dict): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const run of dictArray(execution['runs'])) {
    const runId = nonEmptyString(run['run_id']);
    if (runId === null) continue;
    let passed = index.get(runId);
    if (passed === undefined) {
      passed = new Set<string>();
      index.set(runId, passed);
    }
    for (const result of dictArray(run['results'])) {
      const caseId = nonEmptyString(result['case_id']);
      if (caseId !== null && result['status'] === 'passed') passed.add(caseId);
    }
  }
  return index;
}

/**
 * 校验覆盖台账自身的完整性，并尽量把它锚定到当前执行/清单：
 * - `content_hash` 必须与文件字节（按 coverage 自身口径）一致；
 * - `source_refs` 不得为空，`obligations` 不得为空；
 * - `summary` 必须与义务明细重算结果完全一致；
 * - `verified=true` 必须有可追溯到通过结果的 `execution_evidence`；
 * - `automated=true` 的 `code_artifacts` 必须出现在当前清单且有哈希。
 *
 * 返回稳定的 blocker 码，供 E-G5 / E-C-G5 直接写入 blockers。
 */
export function validateAutomationCoverageReport(
  report: Dict,
  options: ValidateAutomationCoverageOptions = {},
): AutomationCoverageIssue[] {
  const issues: AutomationCoverageIssue[] = [];

  if (automationCoverageContentHash(report) !== report['content_hash']) {
    issues.push({ code: 'coverage_content_hash_mismatch' });
  }

  const sourceRefs = report['source_refs'];
  if (!Array.isArray(sourceRefs) || sourceRefs.length === 0) {
    issues.push({ code: 'coverage_source_refs_missing' });
  }

  const rawObligations = report['obligations'];
  const obligations = dictArray(rawObligations);
  if (!Array.isArray(rawObligations) || rawObligations.length === 0) {
    issues.push({ code: 'coverage_obligations_empty' });
    return issues;
  }

  const summary = report['summary'];
  const expected = automationCoverageSummaryFromObligations(obligations);
  if (!isDict(summary) || canonicalJson(summary) !== canonicalJson(expected)) {
    issues.push({ code: 'coverage_summary_mismatch' });
  }

  const manifestIndex =
    options.manifest === undefined || options.manifest === null
      ? null
      : manifestHashIndex(options.manifest);
  if (options.manifest === null) {
    issues.push({ code: 'coverage_manifest_missing' });
  }
  const executionIndex =
    options.execution === undefined || options.execution === null
      ? null
      : passedResultIndex(options.execution);
  if (options.execution === null) {
    issues.push({ code: 'coverage_execution_missing' });
  }

  if (options.obligationLedger !== undefined && options.obligationLedger !== null) {
    issues.push(...obligationSetIssues(obligations, options.obligationLedger));
  }

  // 设计台账是 case_ids 的权威锚：台账一旦声明了某义务的用例绑定，coverage
  // 自己改写 case_ids（例如把受影响用例改标为未受影响）必须 fail closed。
  const ledgerCaseIds = new Map<string, Set<string>>();
  if (options.obligationLedger !== undefined && options.obligationLedger !== null) {
    for (const row of dictArray(options.obligationLedger['obligations'])) {
      const obligationId = nonEmptyString(row['obligation_id']);
      if (obligationId === null || ledgerCaseIds.has(obligationId)) continue;
      const bound = new Set<string>();
      for (const caseId of stringArray(row['case_ids'])) bound.add(caseId);
      const coveredBy = isDict(row['covered_by']) ? row['covered_by'] : {};
      for (const caseId of stringArray(coveredBy['test_case_ids'])) {
        bound.add(caseId);
      }
      if (bound.size > 0) ledgerCaseIds.set(obligationId, bound);
    }
  }

  const seen = new Set<string>();
  obligations.forEach((obligation, position) => {
    const obligationId = nonEmptyString(obligation['obligation_id']);
    const label = obligationId ?? `#${position}`;
    if (obligationId === null) {
      issues.push({ code: `coverage_obligation_invalid: ${label}` });
    } else if (seen.has(obligationId)) {
      issues.push({ code: `coverage_obligation_duplicate: ${obligationId}` });
    } else {
      seen.add(obligationId);
    }
    if (normalizeRisk(obligation['risk_level']) === null) {
      issues.push({ code: `coverage_obligation_invalid: ${label}` });
    }

    const automated = obligation['automated'] === true;
    const verified = obligation['verified'] === true;
    const caseIds = stringArray(obligation['case_ids']);
    const codeArtifacts = stringArray(obligation['code_artifacts']);
    const evidence = stringArray(obligation['execution_evidence']);

    const ledgerBound = obligationId === null ? undefined : ledgerCaseIds.get(obligationId);
    if (ledgerBound !== undefined) {
      const coverageBound = new Set(caseIds);
      const consistent =
        ledgerBound.size === coverageBound.size &&
        [...ledgerBound].every((caseId) => coverageBound.has(caseId));
      if (!consistent) {
        issues.push({ code: `coverage_case_ids_mismatch: ${label}` });
      }
    }

    if (automated) {
      if (codeArtifacts.length === 0) {
        issues.push({ code: `coverage_manifest_unbound: ${label}` });
      } else if (manifestIndex !== null) {
        for (const artifactPath of codeArtifacts) {
          if (manifestIndex.get(artifactPath) !== true) {
            issues.push({ code: `coverage_manifest_unbound: ${label}` });
            break;
          }
        }
      }
    }

    if (!verified) return;

    let bound = automated && caseIds.length > 0 && evidence.length > 0;
    if (bound && executionIndex !== null) {
      for (const entry of evidence) {
        const separator = entry.lastIndexOf('/');
        if (separator <= 0) {
          bound = false;
          break;
        }
        const runId = entry.slice(0, separator);
        const caseId = entry.slice(separator + 1);
        if (!caseIds.includes(caseId)) {
          bound = false;
          break;
        }
        if (executionIndex.get(runId)?.has(caseId) !== true) {
          bound = false;
          break;
        }
      }
    }
    if (!bound) {
      issues.push({ code: `coverage_evidence_unbound: ${label}` });
    }
  });

  return issues;
}

export interface CoverageEvidenceContext {
  /** 从 coverage-waiver(-ir).json 收集到的原始豁免记录（未验签）。 */
  waiverRows: Dict[];
  /** 设计期 coverage-obligation-ir；验签摘要必须对着同一份台账。 */
  obligationLedger: Dict | null;
  /** 台账存在但无法解析；必须阻断而不是静默跳过集合比对。 */
  obligationLedgerInvalid: boolean;
  /** ATD_LEDGER_KEY；缺失时任何豁免都无法验签，按 fail closed 处理。 */
  ledgerKey: string | null;
}

function hasEvidenceValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return value !== null && value !== undefined;
}

function firstNonEmptyIn(record: Dict, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

function firstTimestampIn(record: Dict, keys: readonly string[]): Date | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'string' || value.trim() === '') continue;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  return null;
}

function approverList(value: unknown): string[] {
  if (typeof value === 'string') {
    return value.trim() === '' ? [] : [value.trim()];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function readLedgerKey(): string | null {
  const value = process.env[LEDGER_KEY_ENV];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function readCoverageWaiverRows(runDir: string): Dict[] {
  const artifacts: Dict = {};
  WAIVER_FILES.forEach((file, index) => {
    const path = join(runDir, ARTIFACTS_DIR, file);
    if (!isFile(path)) return;
    try {
      artifacts[WAIVER_ARTIFACT_KEYS[index]] = loadJson(path);
    } catch {
      // 无法解析的豁免产物提供不了任何合法证据（fail closed）。
    }
  });
  return collect_waivers(artifacts);
}

/** 读取覆盖证据所需的豁免台账、豁免记录与签名密钥。 */
export function readCoverageEvidenceContext(
  runDir: string,
): CoverageEvidenceContext {
  let obligationLedger: Dict | null = null;
  let obligationLedgerInvalid = false;
  try {
    obligationLedger = optionalArtifact(runDir, OBLIGATION_FILE);
  } catch {
    obligationLedger = null;
    obligationLedgerInvalid = true;
  }
  return {
    waiverRows: readCoverageWaiverRows(runDir),
    obligationLedger,
    obligationLedgerInvalid,
    ledgerKey: readLedgerKey(),
  };
}

function waiverBelongsToObligation(waiver: Dict, obligation: Dict): boolean {
  const waiverObligationId = nonEmptyString(waiver['obligation_id']);
  const obligationId =
    nonEmptyString(obligation['obligation_id']) ??
    nonEmptyString(obligation['id']);
  if (
    waiverObligationId !== null &&
    obligationId !== null &&
    waiverObligationId !== obligationId
  ) {
    return false;
  }
  return true;
}

/**
 * 通过 waiver 工具平面验签：结构、职责分离、有效期、台账摘要与 HMAC 签名
 * 全部通过才算合法；CRITICAL 的批准人先去空白再去重。
 */
function isVerifiedWaiverRow(
  waiver: Dict,
  obligation: Dict,
  context: CoverageEvidenceContext,
): boolean {
  if (context.obligationLedger === null) return false;
  const errors = verify_waiver(waiver, context.obligationLedger, {
    key: context.ledgerKey,
  });
  if (errors.length > 0) return false;
  const risk = normalizeRisk(obligation['risk_level']) ?? '';
  const approvers = approverList(waiver['approved_by']);
  if (approvers.length === 0) return false;
  if (risk === 'CRITICAL' && new Set(approvers).size < 2) return false;
  return true;
}

function manualEvidenceSatisfies(obligation: Dict): boolean {
  const obligationOwner = firstNonEmptyIn(
    obligation,
    COVERAGE_EVIDENCE_OWNER_KEYS,
  );
  const obligationTime = firstTimestampIn(
    obligation,
    COVERAGE_EVIDENCE_TIME_KEYS,
  );

  for (const key of COVERAGE_MANUAL_EVIDENCE_KEYS) {
    const value = obligation[key];
    if (isDict(value)) {
      const owner =
        firstNonEmptyIn(value, COVERAGE_EVIDENCE_OWNER_KEYS) ?? obligationOwner;
      const at =
        firstTimestampIn(value, COVERAGE_EVIDENCE_TIME_KEYS) ?? obligationTime;
      const detail =
        hasEvidenceValue(value['evidence']) ||
        hasEvidenceValue(value['description']) ||
        hasEvidenceValue(value['evidence_ref']) ||
        hasEvidenceValue(value['result']);
      if (owner !== null && at !== null && detail) return true;
    } else if (typeof value === 'string' && value.trim() !== '') {
      if (obligationOwner !== null && obligationTime !== null) return true;
    }
  }
  return false;
}

/**
 * 未验证义务的合法替代证据：经 waiver 平面验签的豁免，或带责任人与时间
 * 的人工执行证据。`covered` / `point_covered` 等 disposition 一律不算。
 */
export function hasLegalCoverageEvidence(
  obligation: Dict,
  context: CoverageEvidenceContext,
): boolean {
  for (const key of COVERAGE_WAIVER_REF_KEYS) {
    const value = obligation[key];
    if (typeof value === 'string' && value.trim() !== '') {
      const reference = value.trim();
      const row = context.waiverRows.find((candidate) => {
        for (const idKey of ['waiver_id', 'id']) {
          const candidateId = candidate[idKey];
          if (typeof candidateId === 'string' && candidateId.trim() === reference) {
            return true;
          }
        }
        return false;
      });
      if (
        row !== undefined &&
        waiverBelongsToObligation(row, obligation) &&
        isVerifiedWaiverRow(row, obligation, context)
      ) {
        return true;
      }
    } else if (isDict(value)) {
      if (
        waiverBelongsToObligation(value, obligation) &&
        isVerifiedWaiverRow(value, obligation, context)
      ) {
        return true;
      }
    }
  }

  return manualEvidenceSatisfies(obligation);
}

function ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 1.0;
  return Math.round((numerator / denominator) * 10000) / 10000;
}

/**
 * 从义务明细重算 summary。构建与门禁校验共用同一口径，避免“明细一套、
 * summary 另一套”的伪造产物通过。
 */
export function automationCoverageSummaryFromObligations(
  obligations: Dict[],
): Dict {
  const byRisk: Record<RiskLevel, { total: number; verified: number }> = {
    CRITICAL: { total: 0, verified: 0 },
    HIGH: { total: 0, verified: 0 },
    MEDIUM: { total: 0, verified: 0 },
    LOW: { total: 0, verified: 0 },
  };
  let designedCount = 0;
  let automatedCount = 0;
  let verifiedCount = 0;

  for (const obligation of obligations) {
    const risk = normalizeRisk(obligation['risk_level']) ?? 'MEDIUM';
    const bucket = byRisk[risk];
    bucket.total += 1;
    if (obligation['designed'] === true) designedCount += 1;
    if (obligation['automated'] === true) automatedCount += 1;
    if (obligation['verified'] === true) {
      verifiedCount += 1;
      bucket.verified += 1;
    }
  }

  const total = obligations.length;
  return {
    total,
    designed: ratio(designedCount, total),
    automated: ratio(automatedCount, total),
    verified: ratio(verifiedCount, total),
    by_risk: {
      CRITICAL: { ...byRisk.CRITICAL },
      HIGH: { ...byRisk.HIGH },
      MEDIUM: { ...byRisk.MEDIUM },
      LOW: { ...byRisk.LOW },
    },
  };
}

/** 最新一轮执行：按 finished_at 选择；缺失或相同时取后出现者。 */
function latestRun(report: Dict | null): Dict | null {
  if (!report) return null;
  const runs = dictArray(report['runs']);
  let best: Dict | null = null;
  let bestKey = '';
  for (const run of runs) {
    const key = nonEmptyString(run['finished_at']) ?? '';
    if (best === null || key >= bestKey) {
      best = run;
      bestKey = key;
    }
  }
  return best;
}

function resultRows(run: Dict | null, caseIds: Set<string>): ResultRow[] {
  if (!run) return [];
  const rows: ResultRow[] = [];
  for (const result of dictArray(run['results'])) {
    const caseId = nonEmptyString(result['case_id']);
    const status = nonEmptyString(result['status']);
    if (caseId === null || status === null || !caseIds.has(caseId)) continue;
    rows.push({
      case_id: caseId,
      status,
      failure_category: nonEmptyString(result['failure_category']),
      retry_of: nonEmptyString(result['retry_of']),
    });
  }
  return rows;
}

function flakyCaseIds(report: Dict | null): Set<string> {
  const ids = new Set<string>();
  if (!report) return ids;
  for (const entry of dictArray(report['cases'])) {
    const caseId = nonEmptyString(entry['case_id']);
    if (caseId === null) continue;
    if (entry['flaky'] === true || entry['is_flaky'] === true) ids.add(caseId);
  }
  return ids;
}

/** obligation_id -> 首条 disposition 记录（用于传播合法处置与人工证据）。 */
function dispositionEntryIndex(report: Dict | null): Map<string, Dict> {
  const index = new Map<string, Dict>();
  if (!report) return index;
  for (const entry of dictArray(report['dispositions'])) {
    const obligationId = nonEmptyString(entry['obligation_id']);
    if (obligationId === null || index.has(obligationId)) continue;
    index.set(obligationId, entry);
  }
  return index;
}

function dispositionOf(entry: Dict | undefined): string | undefined {
  if (entry === undefined) return undefined;
  for (const key of ['disposition', 'requested_disposition']) {
    const candidate = entry[key];
    if (typeof candidate === 'string' && DISPOSITIONS.has(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function planCaseIds(plan: Dict): Set<string> {
  const ids = new Set<string>();
  for (const item of dictArray(plan['items'])) {
    const caseId = nonEmptyString(item['case_id']);
    if (caseId !== null) ids.add(caseId);
  }
  return ids;
}

function manifestArtifacts(manifest: Dict): ManifestArtifact[] {
  const artifacts: ManifestArtifact[] = [];
  for (const artifact of dictArray(manifest['artifacts'])) {
    const path = nonEmptyString(artifact['path']);
    if (path === null) continue;
    artifacts.push({
      path,
      case_ids: new Set(stringArray(artifact['source_case_ids'])),
      has_content_hash: nonEmptyString(artifact['content_hash']) !== null,
    });
  }
  return artifacts;
}

/**
 * 构造义务种子。
 *
 * 有覆盖义务台账时使用其全部 obligations（未被任何用例引用的义务同样保留，
 * 记为 designed=false，以保持设计覆盖分母稳定）；台账缺失时按用例合成
 * `CASE-<case_id>` 义务。
 */
function buildSeeds(
  testCases: Dict[],
  coverageObligations: Dict | null,
): ObligationSeed[] {
  if (coverageObligations === null) {
    return testCases.map((testCase) => {
      const caseId = nonEmptyString(testCase['case_id']) ?? 'unknown';
      return {
        obligation_id: `CASE-${caseId}`,
        risk_level: riskOfCase(testCase),
        synthetic: true,
        case_ids: new Set([caseId]),
      };
    });
  }

  const seeds = new Map<string, ObligationSeed>();
  for (const obligation of dictArray(coverageObligations['obligations'])) {
    const obligationId = nonEmptyString(obligation['obligation_id']);
    if (obligationId === null || seeds.has(obligationId)) continue;
    seeds.set(obligationId, {
      obligation_id: obligationId,
      risk_level: normalizeRisk(obligation['risk_level']) ?? 'MEDIUM',
      synthetic: false,
      case_ids: new Set<string>(),
    });
  }

  for (const testCase of testCases) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId === null) continue;
    for (const obligationId of stringArray(testCase['coverage_obligation_ids'])) {
      seeds.get(obligationId)?.case_ids.add(caseId);
    }
  }
  return [...seeds.values()];
}

interface VerificationOutcome {
  verified: boolean;
  evidence: string[];
}

/** 该轮执行是否为 mock 证据（契约/演示），不能作为正式保障证据。 */
function isMockExecutionRun(run: Dict | null): boolean {
  if (run === null) return false;
  const adapter = nonEmptyString(run['adapter']) ?? '';
  const metadata = isDict(run['metadata']) ? run['metadata'] : {};
  return (
    adapter.startsWith('mock') ||
    metadata['mock'] === true ||
    metadata['evidence_kind'] === 'mock'
  );
}

export type RunAssuranceScope = 'contract' | 'assurance';

/**
 * 读取 run.json 的 assurance_scope。缺失 run.json 时返回 null（历史/测试
 * 夹具），存在但缺字段或无法解析时按 `assurance` fail closed——不能靠删除
 * 字段把 mock 证据伪装成已验证。
 */
function declaredAssuranceScope(runDir: string): RunAssuranceScope | null {
  const path = join(runDir, 'run.json');
  if (!isFile(path)) return null;
  let run: Dict;
  try {
    run = loadJson(path);
  } catch {
    return 'assurance';
  }
  const value = run['assurance_scope'];
  if (value === 'contract' || value === 'assurance') return value;
  return 'assurance';
}

/**
 * verified 判定：
 * - 至少一条被引用用例在最新一轮为 passed；
 * - 不被任何被引用用例标记为 flaky；
 * - 不存在非环境类 failed/error；
 * - 环境类失败必须有 retry_of 标记的通过结果，否则视为未验证；
 * - assurance scope 下 mock 证据不得计入 verified（返回无证据）。
 */
function evaluateVerification(
  caseIds: string[],
  run: Dict | null,
  flaky: Set<string>,
  options: { rejectMock?: boolean } = {},
): VerificationOutcome {
  const caseIdSet = new Set(caseIds);
  const rows = resultRows(run, caseIdSet);
  const runId = run === null ? '' : nonEmptyString(run['run_id']) ?? 'unknown';

  // assurance scope 不接受 mock 证据：即使状态为 passed 也不计入 verified，
  // 也不传播执行证据（契约证据只能出现在 contract scope）。
  if (options.rejectMock === true && isMockExecutionRun(run)) {
    return { verified: false, evidence: [] };
  }

  const passed = new Set<string>();
  const retriedPass = new Set<string>();
  const unresolved = new Set<string>();
  const environmentFailures = new Set<string>();
  const evidence = new Set<string>();

  for (const row of rows) {
    if (row.status === 'passed') {
      passed.add(row.case_id);
      if (row.retry_of !== null) retriedPass.add(row.case_id);
      evidence.add(`${runId}/${row.case_id}`);
    } else if (row.status === 'failed' || row.status === 'error') {
      if (row.failure_category === 'environment') {
        environmentFailures.add(row.case_id);
      } else {
        unresolved.add(row.case_id);
      }
    }
  }

  let verified = passed.size > 0;
  if (verified && caseIds.some((caseId) => flaky.has(caseId))) verified = false;
  if (verified && unresolved.size > 0) verified = false;
  if (verified) {
    for (const caseId of environmentFailures) {
      if (!retriedPass.has(caseId)) {
        verified = false;
        break;
      }
    }
  }

  return { verified, evidence: [...evidence].sort(compareStrings) };
}

function buildSourceRefs(
  has: {
    obligations: boolean;
    dispositions: boolean;
    execution: boolean;
    flake: boolean;
    waivers: string[];
  },
): Dict[] {
  const refs: Dict[] = [
    {
      artifact_type: 'test_case_ir',
      path: 'artifacts/test-case-ir.json',
    },
    {
      artifact_type: 'automation_design_ir',
      path: 'artifacts/automation-design-ir.json',
    },
    {
      artifact_type: 'automation_plan_ir',
      path: 'artifacts/automation-plan-ir.json',
    },
    {
      artifact_type: 'code_manifest',
      path: 'artifacts/code-manifest.json',
    },
  ];
  if (has.obligations) {
    refs.push({
      artifact_type: 'coverage_obligation_ir',
      path: 'artifacts/coverage-obligation-ir.json',
    });
  }
  if (has.dispositions) {
    refs.push({
      artifact_type: 'coverage_disposition_ir',
      path: 'artifacts/coverage-disposition-ir.json',
    });
  }
  if (has.execution) {
    refs.push({
      artifact_type: 'execution_report_ir',
      path: 'artifacts/execution-report-ir.json',
    });
  }
  if (has.flake) {
    refs.push({
      artifact_type: 'flake_report_ir',
      path: 'artifacts/flake-report-ir.json',
    });
  }
  for (const path of has.waivers) {
    refs.push({ artifact_type: 'coverage_waiver', path });
  }
  return refs;
}

/**
 * 构建三层覆盖台账并写入 `<runDir>/artifacts/automation-coverage-ir.json`。
 *
 * 缺少任一必需输入时抛出 `ValueError`；可选输入缺失时按“尚无证据”处理。
 */
export function buildAutomationCoverage(
  options: BuildAutomationCoverageOptions,
): BuildAutomationCoverageResult {
  const runDir = resolve(options.runDir);

  const testCaseIr = requireArtifact(runDir, TEST_CASE_FILE);
  requireArtifact(runDir, DESIGN_FILE);
  const plan = requireArtifact(runDir, PLAN_FILE);
  const manifest = requireArtifact(runDir, MANIFEST_FILE);

  const coverageObligations = optionalArtifact(runDir, OBLIGATION_FILE);
  const coverageDispositions = optionalArtifact(runDir, DISPOSITION_FILE);
  const execution = optionalArtifact(runDir, EXECUTION_FILE);
  const flake = optionalArtifact(runDir, FLAKE_FILE);

  const testCases = dictArray(testCaseIr['test_cases']);
  const seeds = buildSeeds(testCases, coverageObligations);
  const planned = planCaseIds(plan);
  const artifacts = manifestArtifacts(manifest);
  const scope = declaredAssuranceScope(runDir);
  const latest = latestRun(execution);
  const flaky = flakyCaseIds(flake);
  const dispositionEntries = dispositionEntryIndex(coverageDispositions);

  // 豁免必须经 waiver 平台验签后才传播到 coverage IR；密钥缺失时按
  // fail closed 处理（义务保持未验证，E-G5 会阻断）。
  const evidenceContext: CoverageEvidenceContext = {
    waiverRows: readCoverageWaiverRows(runDir),
    obligationLedger: coverageObligations,
    obligationLedgerInvalid: false,
    ledgerKey: readLedgerKey(),
  };
  const verifiedWaivers = new Map<string, Dict>();
  for (const row of evidenceContext.waiverRows) {
    const obligationId = nonEmptyString(row['obligation_id']);
    if (obligationId === null) continue;
    const waiverObligation = {
      obligation_id: obligationId,
      risk_level: row['risk_level'],
    };
    if (isVerifiedWaiverRow(row, waiverObligation, evidenceContext)) {
      verifiedWaivers.set(obligationId, row);
    }
  }

  const propagatedEvidenceKeys: readonly string[] = [
    ...COVERAGE_WAIVER_REF_KEYS,
    ...COVERAGE_MANUAL_EVIDENCE_KEYS,
    ...COVERAGE_EVIDENCE_OWNER_KEYS,
    ...COVERAGE_EVIDENCE_TIME_KEYS,
  ];

  const obligations: Dict[] = [];

  for (const seed of seeds) {
    const caseIds = [...seed.case_ids].sort(compareStrings);
    const designed = seed.synthetic || caseIds.length > 0;

    const automatedCaseIds = caseIds.filter(
      (caseId) =>
        planned.has(caseId) &&
        artifacts.some(
          (artifact) =>
            artifact.has_content_hash && artifact.case_ids.has(caseId),
        ),
    );
    const automated = automatedCaseIds.length > 0;

    const codeArtifacts = sortedUnique(
      artifacts
        .filter(
          (artifact) =>
            artifact.has_content_hash &&
            automatedCaseIds.some((caseId) => artifact.case_ids.has(caseId)),
        )
        .map((artifact) => artifact.path),
    );

    const verification = evaluateVerification(caseIds, latest, flaky, {
      rejectMock: scope === 'assurance',
    });
    // contract 是显式契约参考：mock/契约证据可以入选，但绝不声明正式保障，
    // 因此 verified 恒为 false（conformance/eval 也要求这一点）。
    const verified = scope === 'contract' ? false : automated && verification.verified;

    const dispositionEntry = dispositionEntries.get(seed.obligation_id);
    const waiver = verifiedWaivers.get(seed.obligation_id);
    const explicitDisposition = dispositionOf(dispositionEntry);
    let disposition =
      waiver !== undefined
        ? 'waived'
        : explicitDisposition ?? (verified ? 'covered' : 'pending');
    // verified=false 时 covered/point_covered 与语义冲突；contract 统一落到
    // pending（waiver 或显式 not_applicable 保持原样）。
    if (
      scope === 'contract' &&
      waiver === undefined &&
      (disposition === 'covered' || disposition === 'point_covered')
    ) {
      disposition = 'pending';
    }

    const propagatedEvidence: Dict = {};
    if (waiver !== undefined) {
      propagatedEvidence['waiver'] = waiver;
      propagatedEvidence['waiver_id'] = waiver['waiver_id'];
    }
    if (dispositionEntry !== undefined) {
      for (const key of propagatedEvidenceKeys) {
        if (key in dispositionEntry) {
          propagatedEvidence[key] = dispositionEntry[key];
        }
      }
    }

    obligations.push({
      obligation_id: seed.obligation_id,
      risk_level: seed.risk_level,
      designed,
      automated,
      verified,
      case_ids: caseIds,
      code_artifacts: codeArtifacts,
      execution_evidence: verification.evidence,
      disposition,
      ...propagatedEvidence,
    });
  }

  obligations.sort((a, b) =>
    compareStrings(String(a['obligation_id']), String(b['obligation_id'])),
  );

  const summary = automationCoverageSummaryFromObligations(obligations);

  const projectId = nonEmptyString(testCaseIr['project_id']) ?? 'unknown';
  const taskId = nonEmptyString(testCaseIr['task_id']) ?? 'unknown';
  const sourceRefs = buildSourceRefs({
    obligations: coverageObligations !== null,
    dispositions: coverageDispositions !== null,
    execution: execution !== null,
    flake: flake !== null,
    waivers: WAIVER_FILES.filter((file) =>
      isFile(join(runDir, ARTIFACTS_DIR, file)),
    ).map((file) => `${ARTIFACTS_DIR}/${file}`),
  });

  const coreDigest = sha256Text(
    canonicalJson({
      artifact_type: 'automation_coverage_ir',
      obligations,
      summary,
    }),
  );
  const digestHex = coreDigest.slice('sha256:'.length);

  const report: Dict = {
    artifact_id: `ACIR-${digestHex.slice(0, 12)}`,
    artifact_type: 'automation_coverage_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: sourceRefs,
    created_by: 'build-automation-coverage',
    created_at: utcNow(),
    version: 1,
    content_hash: '',
    status: 'draft',
    quality_status: 'pending',
    obligations,
    summary,
  };
  if (scope !== null) {
    // contract 必须显式 assurance_open=true；assurance 明确不开放。
    report['assurance_open'] = scope === 'contract';
  }
  if (coverageObligations === null && options.allowSyntheticObligations === true) {
    // 只有调用本工具并显式开关（交付夹具）才会写入该工具侧标记。
    report['synthetic_obligations'] = true;
  }
  report['content_hash'] = automationCoverageContentHash(report);

  const reportPath = join(runDir, ARTIFACTS_DIR, REPORT_NAME);
  writeJsonAtomic(reportPath, report);
  return { reportPath, report };
}
