/** 由工具平面把适配器的原始执行结果规范化并写入 `execution-report-ir`。
 *
 * 适配器只采集原始数据；本模块负责补齐缺失结果、失败归因、哈希与产物封套，
 * 并计算 E-G3 门禁。门禁结果不在此落盘，由调用方写入 `gates/E-G3.json`。
 */
import { existsSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import {
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { manifestContentHash } from './code_sync.js';
import {
  EXECUTION_STATUSES,
  FAILURE_CATEGORIES,
} from './execution_types.js';
import type {
  ExecutionCaseResult,
  ExecutionEvidence,
  ExecutionStatus,
  FailureCategory,
  RawExecutionResult,
} from './execution_types.js';

type Dict = Record<string, unknown>;

export interface RecordExecutionOptions {
  runDir: string;
  raw: RawExecutionResult;
  /**
   * 生成/校验结果所用的计划文件；默认 `artifacts/automation-plan-ir.json`。
   * 增量执行传入 `automation-plan-incremental-ir.json`，只按受影响计划项
   * 生成结果，未受影响用例由基线哈希证明而不重跑。
   */
  planPath?: string;
  /** 为 true 时保留既有 runs[]，仅在 run_id 相同时替换；默认覆盖整个报告。 */
  append?: boolean;
}

export interface RecordExecutionResult {
  reportPath: string;
  report: Record<string, unknown>;
}

export interface ExecutionGateResult {
  gate: 'E-G3';
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
}

interface ReportResult extends ExecutionCaseResult {
  classified_by: 'tool_plane';
}

const REPORT_RELATIVE_PATH = join('artifacts', 'execution-report-ir.json');
const PLAN_RELATIVE_PATH = join('artifacts', 'automation-plan-ir.json');
const MANIFEST_RELATIVE_PATH = join('artifacts', 'code-manifest.json');
const FLAKE_RELATIVE_PATH = join('artifacts', 'flake-report-ir.json');
const TEST_CASE_RELATIVE_PATH = join('artifacts', 'test-case-ir.json');

/** 明确的失败消息不可归类时只能落到 `other`，并由 E-G3 阻断。 */
const ENVIRONMENT_FAILURE_RE =
  /Connection refused|timed out|TimeoutError|ModuleNotFoundError|pytest: command not found|No such file|network is unreachable/i;

/** 计算 content_hash 时排除的字段：自身哈希与易变时间。 */
const HASH_EXCLUDED_FIELDS = new Set([
  'content_hash',
  'created_at',
  'started_at',
  'finished_at',
]);

/** code-manifest artifact 状态只升不降。 */
const CODE_STATUS_RANK: Record<string, number> = {
  scaffolded: 0,
  generated: 1,
  validated: 2,
  verified: 3,
};

function normalizedArtifactPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized === '' ? null : normalized;
}

/**
 * 把通过用例对应的代码文件在 `code-manifest` 中推进到 `verified`。
 * 只改 `status` 并重算清单自哈希，不触碰代码文件哈希；返回是否写盘。
 */
function markPassedCodeVerified(
  manifestPath: string,
  results: ReportResult[],
): void {
  const passed = new Set<string>();
  for (const result of results) {
    if (result.status !== 'passed') continue;
    const artifactPath = normalizedArtifactPath(result.code_artifact);
    if (artifactPath !== null) passed.add(artifactPath);
  }
  if (passed.size === 0) return;

  let manifest: Dict;
  try {
    manifest = loadJson(manifestPath);
  } catch {
    return;
  }
  const artifacts = Array.isArray(manifest['artifacts']) ? manifest['artifacts'] : [];
  let changed = false;
  for (const entry of artifacts) {
    if (!isDict(entry)) continue;
    const artifactPath = normalizedArtifactPath(entry['path']);
    if (artifactPath === null || !passed.has(artifactPath)) continue;
    const current = typeof entry['status'] === 'string' ? entry['status'] : '';
    if ((CODE_STATUS_RANK[current] ?? -1) < CODE_STATUS_RANK['verified']) {
      entry['status'] = 'verified';
      changed = true;
    }
  }
  if (!changed) return;
  manifest['content_hash'] = manifestContentHash(manifest);
  writeJsonAtomic(manifestPath, manifest);
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asDuration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

function asStatus(value: unknown, caseId: string): ExecutionStatus {
  if (
    typeof value === 'string' &&
    (EXECUTION_STATUSES as readonly string[]).includes(value)
  ) {
    return value as ExecutionStatus;
  }
  throw new ValueError(`无效的执行状态：${caseId}：${String(value)}`);
}

function asCategory(value: unknown): FailureCategory {
  if (
    typeof value === 'string' &&
    (FAILURE_CATEGORIES as readonly string[]).includes(value)
  ) {
    return value as FailureCategory;
  }
  return null;
}

/** 工具平面裁决失败归因：显式分类优先，否则按确定性消息规则归类。 */
function classifyFailure(
  status: ExecutionStatus,
  category: FailureCategory,
  message: string | null,
): FailureCategory {
  if (category !== null) return category;
  if (status !== 'failed' && status !== 'error') return null;
  return ENVIRONMENT_FAILURE_RE.test(message ?? '') ? 'environment' : 'other';
}

function normalizeEvidence(value: unknown): ExecutionEvidence[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).filter(isDict).map((entry) => ({
    kind: textOrNull(entry['kind']) ?? '',
    path: textOrNull(entry['path']) ?? '',
    hash: textOrNull(entry['hash']),
  }));
}

/** 缺少结果时补一条 blocked/other，交给 E-G3 阻断。 */
function missingResult(caseId: string, codeArtifact: string): ReportResult {
  return {
    case_id: caseId,
    code_artifact: codeArtifact,
    status: 'blocked',
    duration_ms: 0,
    failure_category: 'other',
    skip_reason: null,
    message: 'missing_result',
    evidence: [],
    retry_of: null,
    classified_by: 'tool_plane',
  };
}

function normalizeResult(
  caseId: string,
  planArtifact: string,
  raw: Dict | null,
): ReportResult {
  if (raw === null) return missingResult(caseId, planArtifact);

  const status = asStatus(raw['status'], caseId);
  const message = textOrNull(raw['message']);
  const failureCategory = classifyFailure(
    status,
    asCategory(raw['failure_category']),
    message,
  );
  // 无理由的 skip 保持 null，由 E-G3 阻断；空白理由同样视为缺失。
  const skipReason = nonEmptyString(raw['skip_reason']);

  return {
    case_id: caseId,
    code_artifact: nonEmptyString(raw['code_artifact']) ?? planArtifact,
    status,
    duration_ms: asDuration(raw['duration_ms']),
    failure_category: failureCategory,
    skip_reason: skipReason,
    message,
    evidence: normalizeEvidence(raw['evidence']),
    retry_of: textOrNull(raw['retry_of']),
    classified_by: 'tool_plane',
  };
}

function stripHashFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripHashFields);
  if (isDict(value)) {
    const out: Dict = {};
    for (const [key, item] of Object.entries(value)) {
      if (HASH_EXCLUDED_FIELDS.has(key)) continue;
      out[key] = stripHashFields(item);
    }
    return out;
  }
  return value;
}

function deterministicHash(document: Dict): string {
  return sha256Text(canonicalJson(stripHashFields(document)));
}

/** execution-report-ir 的 content_hash 口径；批准后重算时复用。 */
export function executionReportContentHash(report: Dict): string {
  return deterministicHash(report);
}

/** run_id 由结果内容派生，不嵌入时间戳，重复记录同一原始结果时保持稳定。 */
function runIdFor(runContent: Dict): string {
  const digest = sha256Text(canonicalJson(runContent));
  return `RUN-${digest.slice('sha256:'.length, 'sha256:'.length + 12)}`;
}

function runIdContent(
  adapter: string,
  adapterVersion: string,
  engine: string,
  engineVersion: string | null,
  envFingerprint: string | null,
  codeManifestHash: string | null,
  results: ReportResult[],
): Dict {
  return {
    adapter,
    adapter_version: adapterVersion,
    engine,
    engine_version: engineVersion,
    env_fingerprint: envFingerprint,
    code_manifest_hash: codeManifestHash,
    results,
  };
}

/** 追加模式合并：同一 run_id 视为同一次语义执行，原位替换而非重复。 */
function mergeRun(priorRuns: Dict[], run: Dict): Dict[] {
  const runId = nonEmptyString(run['run_id']);
  if (runId !== null) {
    const index = priorRuns.findIndex(
      (candidate) => nonEmptyString(candidate['run_id']) === runId,
    );
    if (index >= 0) {
      const merged = [...priorRuns];
      merged[index] = run;
      return merged;
    }
  }
  return [...priorRuns, run];
}

export function recordExecution(
  options: RecordExecutionOptions,
): RecordExecutionResult {
  const runDir = resolve(options.runDir);
  const planPath =
    options.planPath !== undefined
      ? resolve(runDir, options.planPath)
      : join(runDir, PLAN_RELATIVE_PATH);
  if (!isFile(planPath)) {
    throw new ValueError(`缺少 automation-plan-ir：${planPath}`);
  }
  const plan = loadJson(planPath);
  if (!Array.isArray(plan['items'])) {
    throw new ValueError(`automation-plan-ir 缺少 items 数组：${planPath}`);
  }
  const planItems = (plan['items'] as unknown[]).filter(isDict);

  const warnings: string[] = [];
  const reportPath = join(runDir, REPORT_RELATIVE_PATH);

  // 追加模式读取既有报告；语义相同的 run 稍后原位替换。
  const priorRuns: Dict[] = [];
  let priorWarnings: string[] = [];
  if (options.append === true && isFile(reportPath)) {
    const previous = loadJson(reportPath);
    if (Array.isArray(previous['runs'])) {
      priorRuns.push(...(previous['runs'] as unknown[]).filter(isDict));
    }
    if (Array.isArray(previous['warnings'])) {
      priorWarnings = (previous['warnings'] as unknown[]).filter(
        (item): item is string => typeof item === 'string',
      );
    }
  }

  const rawList = Array.isArray(options.raw.results)
    ? (options.raw.results as unknown as unknown[]).filter(isDict)
    : [];
  const rawById = new Map<string, Dict>();
  for (const entry of rawList) {
    const caseId = nonEmptyString(entry['case_id']);
    if (caseId === null) {
      warnings.push('result_without_case_id');
      continue;
    }
    if (rawById.has(caseId)) {
      warnings.push(`duplicate_result: ${caseId}`);
      continue;
    }
    rawById.set(caseId, entry);
  }

  const results: ReportResult[] = [];
  const planIds = new Set<string>();
  for (const item of planItems) {
    const caseId = nonEmptyString(item['case_id']);
    if (caseId === null) {
      warnings.push('plan_item_without_case_id');
      continue;
    }
    if (planIds.has(caseId)) {
      warnings.push(`duplicate_plan_item: ${caseId}`);
      continue;
    }
    planIds.add(caseId);
    results.push(
      normalizeResult(
        caseId,
        nonEmptyString(item['code_artifact']) ?? '',
        rawById.get(caseId) ?? null,
      ),
    );
  }
  // 计划外的结果不进入报告，只留下可见警告，避免污染覆盖分母。
  for (const caseId of rawById.keys()) {
    if (!planIds.has(caseId)) warnings.push(`unexpected_result: ${caseId}`);
  }

  const manifestPath = join(runDir, MANIFEST_RELATIVE_PATH);
  let codeManifestHash: string | null = null;
  if (isFile(manifestPath)) {
    // 先把 passed 用例的代码文件推进到 verified，再取清单哈希，保证执行报告
    // 绑定的 `code_manifest_hash` 与落盘清单一致。
    markPassedCodeVerified(manifestPath, results);
    codeManifestHash = sha256File(manifestPath);
  } else {
    warnings.push('missing_code_manifest');
  }

  const metadata = isDict(options.raw.metadata) ? options.raw.metadata : {};
  const envFingerprint = textOrNull(metadata['env_fingerprint']);

  const adapter = nonEmptyString(options.raw.provider) ?? 'unknown';
  const adapterVersion = nonEmptyString(options.raw.provider_version) ?? 'unknown';
  const engine = nonEmptyString(options.raw.engine) ?? 'pytest';
  const engineVersion = textOrNull(options.raw.engine_version);
  const startedAt = nonEmptyString(options.raw.started_at) ?? utcNow();
  const finishedAt = nonEmptyString(options.raw.finished_at) ?? utcNow();

  const idContent = runIdContent(
    adapter,
    adapterVersion,
    engine,
    engineVersion,
    envFingerprint,
    codeManifestHash,
    results,
  );
  const run: Dict = {
    run_id: runIdFor(idContent),
    adapter,
    adapter_version: adapterVersion,
    engine,
    engine_version: engineVersion,
    env_fingerprint: envFingerprint,
    code_manifest_hash: codeManifestHash,
    started_at: startedAt,
    finished_at: finishedAt,
    results,
    artifacts: normalizeEvidence(options.raw.artifacts),
    metadata,
  };

  const planRelativePath = relative(runDir, planPath).split(sep).join('/');
  const planArtifactType = planRelativePath.endsWith(
    'automation-plan-incremental-ir.json',
  )
    ? 'automation_plan_incremental_ir'
    : 'automation_plan_ir';
  const sourceRefs: Dict[] = [
    { artifact_type: planArtifactType, path: planRelativePath },
  ];
  if (codeManifestHash !== null) {
    sourceRefs.push({
      artifact_type: 'code_manifest',
      path: 'artifacts/code-manifest.json',
    });
  }

  const runList =
    options.append === true ? mergeRun(priorRuns, run) : [run];
  const reportWarnings =
    options.append === true
      ? dedupe([...priorWarnings, ...warnings])
      : warnings;

  const artifactDigest = sha256Text(canonicalJson(idContent));
  const report: Dict = {
    artifact_id: `EXIR-${artifactDigest.slice('sha256:'.length, 'sha256:'.length + 12)}`,
    artifact_type: 'execution_report_ir',
    schema_version: '1.0',
    project_id: nonEmptyString(plan['project_id']) ?? 'unknown',
    task_id: nonEmptyString(plan['task_id']) ?? 'unknown',
    source_refs: sourceRefs,
    created_by: 'record-execution',
    created_at: utcNow(),
    version: 1,
    content_hash: '',
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    runs: runList,
    warnings: reportWarnings,
  };
  report['content_hash'] = executionReportContentHash(report);

  writeJsonAtomic(reportPath, report);

  return { reportPath, report };
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

export interface ExecutionGateOptions {
  allowMock?: boolean;
  /** conformance 场景：flaky 只作为告警，不阻断。 */
  allowFlaky?: boolean;
  /**
   * 只要求这些用例有结果。增量发布门禁（E-C-G5）用它把「所有计划用例」
   * 收窄为「受影响用例」；缺省检查全部计划用例。
   */
  requiredCaseIds?: string[];
}

/** 从 test-case-ir 读取高风险用例：P0/P1 或 risk_level HIGH/CRITICAL。 */
function loadHighRiskCases(runDir: string): Map<string, boolean> {
  const path = join(runDir, TEST_CASE_RELATIVE_PATH);
  const risk = new Map<string, boolean>();
  if (!isFile(path)) return risk;
  try {
    const document = loadJson(path);
    const cases = Array.isArray(document['test_cases'])
      ? (document['test_cases'] as unknown[]).filter(isDict)
      : [];
    for (const item of cases) {
      const caseId = nonEmptyString(item['case_id']);
      if (caseId === null) continue;
      const priority = item['priority'];
      const riskLevel = item['risk_level'];
      risk.set(
        caseId,
        priority === 'P0' ||
          priority === 'P1' ||
          riskLevel === 'HIGH' ||
          riskLevel === 'CRITICAL',
      );
    }
  } catch {
    /* 无效的 test-case-ir 不阻断，按 flake 报告里的 risk 兜底。 */
  }
  return risk;
}

/**
 * flake 阻断：高风险 flaky 用例默认阻断；低风险仅告警。
 * `allowFlaky: true` 时全部降级为告警（conformance）。
 */
function applyFlakeGate(
  runDir: string,
  allowFlaky: boolean,
  blockers: string[],
  warnings: string[],
): void {
  const flakePath = join(runDir, FLAKE_RELATIVE_PATH);
  if (!isFile(flakePath)) return;

  let document: Dict;
  try {
    document = loadJson(flakePath);
  } catch (error) {
    blockers.push(`invalid_flake_report: ${String(error)}`);
    return;
  }

  const cases = Array.isArray(document['cases'])
    ? (document['cases'] as unknown[]).filter(isDict)
    : [];
  if (cases.length === 0) return;

  const highRisk = loadHighRiskCases(runDir);
  for (const item of cases) {
    if (item['flaky'] !== true) continue;
    const caseId = nonEmptyString(item['case_id']);
    if (caseId === null) continue;
    const known = highRisk.get(caseId);
    // test-case-ir 缺失该用例时，使用 flake 报告已计算出的 risk。
    const isHigh = known ?? item['risk'] === 'high';
    if (isHigh && !allowFlaky) {
      blockers.push(`flaky_case: ${caseId}`);
    } else {
      warnings.push(`flaky_case: ${caseId}`);
    }
  }
}

/**
 * 计算 E-G3 门禁。环境失败只有警告，必须在真实通过前重试；`mock-*` 证据
 * 默认阻断，只有显式 `allowMock: true`（conformance 场景）才放行。
 * 存在 flake 报告时，高风险 flaky 用例阻断，低风险仅告警。
 */
export function checkExecutionGate(
  runDirInput: string,
  options: ExecutionGateOptions = {},
): ExecutionGateResult {
  const runDir = resolve(runDirInput);
  const blockers: string[] = [];
  const warnings: string[] = [];
  const reportPath = join(runDir, REPORT_RELATIVE_PATH);

  if (!isFile(reportPath)) {
    return {
      gate: 'E-G3',
      status: 'fail',
      blockers: ['missing_execution_report'],
      warnings,
      checked_at: utcNow(),
    };
  }

  let report: Dict;
  try {
    report = loadJson(reportPath);
  } catch (error) {
    return {
      gate: 'E-G3',
      status: 'fail',
      blockers: [`invalid_execution_report: ${String(error)}`],
      warnings,
      checked_at: utcNow(),
    };
  }

  const runs = Array.isArray(report['runs'])
    ? (report['runs'] as unknown[]).filter(isDict)
    : [];

  for (const run of runs) {
    const adapter = nonEmptyString(run['adapter']) ?? '';
    if (adapter.startsWith('mock-') && options.allowMock !== true) {
      blockers.push('mock_evidence_requires_conformance');
    }
  }

  const planPath = join(runDir, PLAN_RELATIVE_PATH);
  let planLoaded = false;
  let planItems: Dict[] = [];
  if (!isFile(planPath)) {
    blockers.push('missing_automation_plan');
  } else {
    try {
      const plan = loadJson(planPath);
      if (Array.isArray(plan['items'])) {
        planItems = (plan['items'] as unknown[]).filter(isDict);
        planLoaded = true;
      } else {
        blockers.push('invalid_automation_plan');
      }
    } catch (error) {
      blockers.push(`invalid_automation_plan: ${String(error)}`);
    }
  }

  const resultCaseIds = new Set<string>();
  const results: Dict[] = [];
  for (const run of runs) {
    const runResults = Array.isArray(run['results'])
      ? (run['results'] as unknown[]).filter(isDict)
      : [];
    for (const result of runResults) {
      const caseId = nonEmptyString(result['case_id']);
      if (caseId !== null) resultCaseIds.add(caseId);
      results.push(result);
    }
  }

  if (planLoaded) {
    const required =
      options.requiredCaseIds === undefined
        ? null
        : new Set(options.requiredCaseIds);
    for (const item of planItems) {
      const caseId = nonEmptyString(item['case_id']);
      if (
        caseId !== null &&
        !resultCaseIds.has(caseId) &&
        (required === null || required.has(caseId))
      ) {
        blockers.push(`missing_result: ${caseId}`);
      }
    }
  }

  for (const result of results) {
    const caseId = nonEmptyString(result['case_id']) ?? '<unknown>';
    const status = result['status'];
    if (status === 'blocked') {
      blockers.push(`blocked: ${caseId}`);
    }
    if (status === 'skipped') {
      const reason = result['skip_reason'];
      if (typeof reason !== 'string' || reason.trim() === '') {
        blockers.push(`missing_skip_reason: ${caseId}`);
      }
    }
    if (status === 'failed' || status === 'error') {
      const category = result['failure_category'];
      if (category === null || category === undefined || category === 'other') {
        blockers.push(`unclassified_failure: ${caseId}`);
      } else if (category === 'environment') {
        warnings.push(`environment_failure: ${caseId}`);
      }
    }
  }

  applyFlakeGate(runDir, options.allowFlaky === true, blockers, warnings);

  const finalBlockers = dedupe(blockers);
  return {
    gate: 'E-G3',
    status: finalBlockers.length === 0 ? 'pass' : 'fail',
    blockers: finalBlockers,
    warnings: dedupe(warnings),
    checked_at: utcNow(),
  };
}

export const record_execution = recordExecution;
export const check_execution_gate = checkExecutionGate;
