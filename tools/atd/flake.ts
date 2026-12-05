/** 跨多次执行计算 flake 并写入 `flake-report-ir.json`。
 *
 * flake 判定口径（设计 §8.4）：同一 `code_manifest_hash` + `env_fingerprint`
 * 下，同一用例多次执行结果不一致（至少一次 `passed`，且至少一次 `failed`
 * 或 `error`）即为 flaky，进入隔离区，不自动判绿。
 *
 * 分组键中的缺失哈希/环境指纹统一用 `'unknown'` 表示；不同代码哈希或不同
 * 环境下的结果属于不同分组，绝不被当作同一次 flake 证据。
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
import { EXECUTION_STATUSES } from './execution_types.js';
import type { ExecutionStatus } from './execution_types.js';

type Dict = Record<string, unknown>;
type Risk = 'high' | 'low';

export interface AnalyzeFlakesOptions {
  runDir: string;
}

export interface FlakeReportResult {
  reportPath: string;
  report: Record<string, unknown>;
}

const REPORT_RELATIVE_PATH = join('artifacts', 'execution-report-ir.json');
const TEST_CASE_RELATIVE_PATH = join('artifacts', 'test-case-ir.json');
const FLAKE_RELATIVE_PATH = join('artifacts', 'flake-report-ir.json');

/** 计算 content_hash 时排除的字段：自身哈希与易变时间。 */
const HASH_EXCLUDED_FIELDS = new Set([
  'content_hash',
  'created_at',
  'generated_at',
  'analyzed_at',
]);

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function asStatus(value: unknown): ExecutionStatus | null {
  if (
    typeof value === 'string' &&
    (EXECUTION_STATUSES as readonly string[]).includes(value)
  ) {
    return value as ExecutionStatus;
  }
  return null;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** 从 test-case-ir 推导每个用例的风险层级；缺失用例按 low 处理。 */
function loadCaseRisk(runDir: string): Map<string, Risk> {
  const path = join(runDir, TEST_CASE_RELATIVE_PATH);
  const risk = new Map<string, Risk>();
  if (!isFile(path)) return risk;

  let document: Dict;
  try {
    document = loadJson(path);
  } catch {
    return risk;
  }

  const cases = Array.isArray(document['test_cases'])
    ? (document['test_cases'] as unknown[]).filter(isDict)
    : [];
  for (const item of cases) {
    const caseId = nonEmptyString(item['case_id']);
    if (caseId === null) continue;
    const priority = item['priority'];
    const riskLevel = item['risk_level'];
    const high =
      priority === 'P0' ||
      priority === 'P1' ||
      riskLevel === 'HIGH' ||
      riskLevel === 'CRITICAL';
    risk.set(caseId, high ? 'high' : 'low');
  }
  return risk;
}

interface CaseGroup {
  case_id: string;
  code_manifest_hash: string;
  env_fingerprint: string | null;
  attempts: number;
  statuses: ExecutionStatus[];
  passed_count: number;
  failed_count: number;
  error_count: number;
  skipped_count: number;
  blocked_count: number;
  last_status: ExecutionStatus;
  last_finished_at: string;
  last_index: number;
  risk: Risk;
}

function newGroup(
  caseId: string,
  codeManifestHash: string,
  envFingerprint: string | null,
  risk: Risk,
): CaseGroup {
  return {
    case_id: caseId,
    code_manifest_hash: codeManifestHash,
    env_fingerprint: envFingerprint,
    attempts: 0,
    statuses: [],
    passed_count: 0,
    failed_count: 0,
    error_count: 0,
    skipped_count: 0,
    blocked_count: 0,
    last_status: 'blocked',
    last_finished_at: '',
    last_index: -1,
    risk,
  };
}

function bumpCount(group: CaseGroup, status: ExecutionStatus): void {
  if (status === 'passed') group.passed_count += 1;
  else if (status === 'failed') group.failed_count += 1;
  else if (status === 'error') group.error_count += 1;
  else if (status === 'skipped') group.skipped_count += 1;
  else if (status === 'blocked') group.blocked_count += 1;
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
 * 读取 `execution-report-ir.json` 的 `runs[]`，按
 * `(case_id, code_manifest_hash, env_fingerprint)` 分组统计并落盘。
 */
export function analyzeExecutionFlakes(
  options: AnalyzeFlakesOptions,
): FlakeReportResult {
  const runDir = resolve(options.runDir);
  const executionPath = join(runDir, REPORT_RELATIVE_PATH);
  if (!isFile(executionPath)) {
    throw new ValueError(`缺少 execution-report-ir：${executionPath}`);
  }
  const execution = loadJson(executionPath);
  const runs = Array.isArray(execution['runs'])
    ? (execution['runs'] as unknown[]).filter(isDict)
    : [];
  const riskByCase = loadCaseRisk(runDir);

  const groups = new Map<string, CaseGroup>();
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    const codeManifestHash = nonEmptyString(run['code_manifest_hash']);
    const envFingerprint = nonEmptyString(run['env_fingerprint']);
    // 缺失值进入分组键时统一为 'unknown'；输出时保留 null 语义。
    const codeKey = codeManifestHash ?? 'unknown';
    const envKey = envFingerprint ?? 'unknown';
    const finishedAt = nonEmptyString(run['finished_at']) ?? '';

    const results = Array.isArray(run['results'])
      ? (run['results'] as unknown[]).filter(isDict)
      : [];
    for (const result of results) {
      const caseId = nonEmptyString(result['case_id']);
      if (caseId === null) continue;

      const key = `${caseId}\u0000${codeKey}\u0000${envKey}`;
      let group = groups.get(key);
      if (group === undefined) {
        group = newGroup(
          caseId,
          codeKey,
          envFingerprint,
          riskByCase.get(caseId) ?? 'low',
        );
        groups.set(key, group);
      }

      group.attempts += 1;
      const status = asStatus(result['status']);
      if (status === null) continue;

      if (!group.statuses.includes(status)) group.statuses.push(status);
      bumpCount(group, status);

      // 最新一次执行：优先按 finished_at，缺失或相同时按数组顺序。
      const isLater =
        finishedAt > group.last_finished_at ||
        (finishedAt === group.last_finished_at && index >= group.last_index);
      if (isLater) {
        group.last_status = status;
        group.last_finished_at = finishedAt;
        group.last_index = index;
      }
    }
  }

  const cases = [...groups.values()].map((group) => {
    const flaky =
      group.passed_count >= 1 &&
      (group.failed_count >= 1 || group.error_count >= 1);
    const passRate =
      group.attempts === 0 ? 0 : round4(group.passed_count / group.attempts);
    return {
      case_id: group.case_id,
      code_manifest_hash: group.code_manifest_hash,
      env_fingerprint: group.env_fingerprint,
      attempts: group.attempts,
      statuses: group.statuses,
      passed_count: group.passed_count,
      failed_count: group.failed_count,
      error_count: group.error_count,
      skipped_count: group.skipped_count,
      blocked_count: group.blocked_count,
      flaky,
      pass_rate: passRate,
      last_status: group.last_status,
      risk: group.risk,
    };
  });

  const flakyCases = cases.filter((item) => item.flaky);
  const summary = {
    total: cases.length,
    flaky: flakyCases.length,
    high_risk_flaky: flakyCases.filter((item) => item.risk === 'high').length,
    // 所有 flaky 用例都进入隔离区，不自动判绿。
    quarantined: flakyCases.length,
  };

  const projectId = nonEmptyString(execution['project_id']) ?? 'unknown';
  const taskId = nonEmptyString(execution['task_id']) ?? 'unknown';
  const sourceRefs: Dict[] = [
    {
      artifact_type: 'execution_report_ir',
      path: 'artifacts/execution-report-ir.json',
    },
  ];
  if (isFile(join(runDir, TEST_CASE_RELATIVE_PATH))) {
    sourceRefs.push({
      artifact_type: 'test_case_ir',
      path: 'artifacts/test-case-ir.json',
    });
  }

  const digest = sha256Text(
    canonicalJson({ artifact_type: 'flake_report_ir', cases, summary }),
  );
  const digestHex = digest.slice('sha256:'.length);

  const report: Dict = {
    artifact_id: `FLIR-${digestHex.slice(0, 12)}`,
    artifact_type: 'flake_report_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: sourceRefs,
    created_by: 'analyze-flakes',
    created_at: utcNow(),
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    content_hash: '',
    cases,
    summary,
  };
  report['content_hash'] = sha256Text(canonicalJson(stripHashFields(report)));

  const reportPath = join(runDir, FLAKE_RELATIVE_PATH);
  writeJsonAtomic(reportPath, report);

  return { reportPath, report };
}

export const analyze_execution_flakes = analyzeExecutionFlakes;
