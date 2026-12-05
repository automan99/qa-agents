/**
 * 自动化变更流水线的确定性门禁（E-C-G1 ~ E-C-G4）。
 *
 * 这些门禁复用既有检测器（`validateCode`、flake 报告、评审报告哈希），但把
 * “变更语义”显式化：受影响集只包含新增/变更用例，未受影响代码用基线哈希
 * 证明。门禁只读取 run 目录，不执行 Python，也不写 `gates/<gate>.json`
 * （由调用方负责）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { validateCode } from './code_validate.js';
import {
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  utcNow,
} from './common.js';
import { isWithin } from './security.js';

type Dict = Record<string, unknown>;

export type AutomationChangeGate = 'E-C-G1' | 'E-C-G2' | 'E-C-G3' | 'E-C-G4';

export interface AutomationChangeGateResult {
  gate: AutomationChangeGate;
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
}

const ARTIFACTS_DIR = 'artifacts';
const CHANGE_SET = 'automation-change-set.json';
const INCREMENTAL_PLAN = 'automation-plan-incremental-ir.json';
const AUTOMATION_PLAN = 'automation-plan-ir.json';
const CODE_MANIFEST = 'code-manifest.json';
const TEST_CASE_IR = 'test-case-ir.json';
const EXECUTION_REPORT = 'execution-report-ir.json';
const FLAKE_REPORT = 'flake-report-ir.json';
const REVIEW_REPORT = 'automation-review-report.json';
const COVERAGE = 'automation-coverage-ir.json';

const HIGH_PRIORITY = new Set(['P0', 'P1']);
const HIGH_RISK = new Set(['HIGH', 'CRITICAL']);
const WAIVING_DISPOSITIONS = new Set(['not_applicable', 'waived']);
const SKIP_RE = /pytest\s*\.\s*skip\s*\(/;
const MISSING_CODE_PREFIX = 'missing_code: ';
const CODE_CHANGED_PREFIX = 'code_changed_without_case_change: ';
const UNMAPPED_PREFIX = 'unmapped_artifact: ';

interface ArtifactState {
  present: boolean;
  valid: boolean;
  data: Dict | null;
}

interface CaseRisk {
  highRisk: boolean;
}

/* ------------------------------------------------------------------ */
/* 通用辅助                                                             */
/* ------------------------------------------------------------------ */

function asDictArray(value: unknown): Dict[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDict);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function isFileLike(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function artifactPath(runDir: string, name: string): string {
  return join(runDir, ARTIFACTS_DIR, name);
}

function readArtifact(runDir: string, name: string): ArtifactState {
  const path = artifactPath(runDir, name);
  if (!isFileLike(path)) return { present: false, valid: false, data: null };
  try {
    return { present: true, valid: true, data: loadJson(path) };
  } catch {
    return { present: true, valid: false, data: null };
  }
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function finalize(
  gate: AutomationChangeGate,
  blockers: string[],
  warnings: string[],
): AutomationChangeGateResult {
  const finalBlockers = dedupe(blockers);
  return {
    gate,
    status: finalBlockers.length === 0 ? 'pass' : 'fail',
    blockers: finalBlockers,
    warnings: dedupe(warnings),
    checked_at: utcNow(),
  };
}

/* ------------------------------------------------------------------ */
/* 共享输入读取                                                         */
/* ------------------------------------------------------------------ */

/** 高风险判定：P0/P1 或 risk_level HIGH/CRITICAL；未知用例按高风险处理。 */
function loadCaseRisk(runDir: string): Map<string, CaseRisk> {
  const index = new Map<string, CaseRisk>();
  const state = readArtifact(runDir, TEST_CASE_IR);
  if (!state.valid || state.data === null) return index;
  for (const testCase of asDictArray(state.data['test_cases'])) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId === null) continue;
    const priority = text(testCase['priority']);
    const riskLevel = text(testCase['risk_level']);
    index.set(caseId, {
      highRisk:
        HIGH_PRIORITY.has(priority) || HIGH_RISK.has(riskLevel),
    });
  }
  return index;
}

function isHighRisk(
  index: Map<string, CaseRisk>,
  caseId: string,
  fallback: boolean,
): boolean {
  return index.get(caseId)?.highRisk ?? fallback;
}

/** 从完整自动化计划读取用例处置；缺失时返回空映射。 */
function loadPlanDispositions(runDir: string): Map<string, string> {
  const index = new Map<string, string>();
  const state = readArtifact(runDir, AUTOMATION_PLAN);
  if (!state.valid || state.data === null) return index;
  for (const item of asDictArray(state.data['items'])) {
    const caseId = nonEmptyString(item['case_id']);
    const disposition = nonEmptyString(item['automation_disposition']);
    if (caseId !== null && disposition !== null) index.set(caseId, disposition);
  }
  return index;
}

function affectedCaseIds(changeSet: Dict | null): string[] {
  if (changeSet === null) return [];
  const cases = isDict(changeSet['cases']) ? changeSet['cases'] : {};
  return sortedUnique([
    ...asStringArray(cases['added']),
    ...asStringArray(cases['changed']),
  ]);
}

function changeSetShapeValid(changeSet: Dict): boolean {
  const cases = changeSet['cases'];
  const code = changeSet['code'];
  if (!isDict(cases) || !isDict(code)) return false;
  for (const key of ['added', 'removed', 'changed', 'unchanged']) {
    if (!Array.isArray(cases[key])) return false;
  }
  for (const key of ['affected', 'removed']) {
    if (!Array.isArray(code[key])) return false;
  }
  return Array.isArray(code['unaffected']);
}

function manifestHashes(manifest: Dict | null): Map<string, string | null> {
  const index = new Map<string, string | null>();
  if (manifest === null) return index;
  for (const artifact of asDictArray(manifest['artifacts'])) {
    const path = nonEmptyString(artifact['path']);
    if (path === null) continue;
    index.set(path, nonEmptyString(artifact['content_hash']));
  }
  return index;
}

/** 最新 run：优先最新 `finished_at`，相同时间取数组后者；全缺失取最后一个。 */
function latestRun(report: Dict | null): Dict | null {
  if (report === null) return null;
  const runs = asDictArray(report['runs']);
  if (runs.length === 0) return null;
  let best = runs[0];
  let bestKey = text(best['finished_at']);
  for (let index = 1; index < runs.length; index += 1) {
    const key = text(runs[index]['finished_at']);
    if (key >= bestKey) {
      best = runs[index];
      bestKey = key;
    }
  }
  return best;
}

/** case_id -> result，重复时后出现者覆盖（视为同一用例的最新结果）。 */
function resultsByCase(run: Dict | null): Map<string, Dict> {
  const index = new Map<string, Dict>();
  if (run === null) return index;
  for (const result of asDictArray(run['results'])) {
    const caseId = nonEmptyString(result['case_id']);
    if (caseId !== null) index.set(caseId, result);
  }
  return index;
}

function passedCaseIds(run: Dict | null): Set<string> {
  const passed = new Set<string>();
  if (run === null) return passed;
  for (const result of asDictArray(run['results'])) {
    const caseId = nonEmptyString(result['case_id']);
    if (caseId !== null && result['status'] === 'passed') passed.add(caseId);
  }
  return passed;
}

function flakeEntries(report: Dict | null): Dict[] {
  if (report === null) return [];
  for (const key of ['cases', 'results', 'entries', 'flakes', 'findings']) {
    const rows = asDictArray(report[key]);
    if (rows.length > 0) return rows;
  }
  return [];
}

function isFlaky(entry: Dict): boolean {
  return (
    entry['flaky'] === true ||
    entry['is_flaky'] === true ||
    entry['status'] === 'flaky'
  );
}

function flakeCaseId(entry: Dict): string | null {
  return (
    nonEmptyString(entry['case_id']) ??
    nonEmptyString(entry['test_case_id'])
  );
}

function flakeIsHighRisk(
  riskIndex: Map<string, CaseRisk>,
  entry: Dict,
  caseId: string,
): boolean {
  const known = riskIndex.get(caseId);
  if (known !== undefined) return known.highRisk;
  const priority = text(entry['priority']);
  if (HIGH_PRIORITY.has(priority)) return true;
  return text(entry['risk']).toLowerCase() === 'high';
}

/* ------------------------------------------------------------------ */
/* 代码读取（用于 pytest.skip 检测）                                     */
/* ------------------------------------------------------------------ */

interface CaseArtifactIndex {
  codeRoot: string;
  byCase: Map<string, string>;
}

function caseArtifactIndex(
  runDir: string,
  incremental: Dict | null,
  plan: Dict | null,
  manifest: Dict | null,
): CaseArtifactIndex {
  const byCase = new Map<string, string>();
  const add = (caseId: unknown, artifact: unknown): void => {
    const id = nonEmptyString(caseId);
    const path = nonEmptyString(artifact);
    if (id !== null && path !== null && !byCase.has(id)) byCase.set(id, path);
  };

  for (const item of asDictArray(incremental?.['items'])) {
    add(item['case_id'], item['code_artifact']);
  }
  for (const item of asDictArray(plan?.['items'])) {
    add(item['case_id'], item['code_artifact']);
  }
  for (const artifact of asDictArray(manifest?.['artifacts'])) {
    const path = artifact['path'];
    for (const caseId of asStringArray(artifact['source_case_ids'])) {
      add(caseId, path);
    }
  }

  const declaredRoot = [
    incremental?.['code_root'],
    plan?.['code_root'],
    manifest?.['code_root'],
  ].find((candidate): candidate is string => nonEmptyString(candidate) !== null);

  return {
    codeRoot: resolve(runDir, nonEmptyString(declaredRoot) ?? join('workspace', 'code')),
    byCase,
  };
}

function readCodeArtifact(codeRoot: string, relativePath: string): string | null {
  const absolute = resolve(codeRoot, relativePath);
  if (!isWithin(codeRoot, absolute) || !isFileLike(absolute)) return null;
  try {
    return readFileSync(absolute, 'utf8');
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* E-C-G1 变更集就绪                                                    */
/* ------------------------------------------------------------------ */

function checkChangeSetReady(runDir: string): AutomationChangeGateResult {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const changeSet = readArtifact(runDir, CHANGE_SET);
  if (!changeSet.present) {
    return finalize('E-C-G1', ['missing_change_set'], warnings);
  }
  if (!changeSet.valid || changeSet.data === null) {
    return finalize('E-C-G1', ['invalid_change_set'], warnings);
  }

  const data = changeSet.data;
  if (!changeSetShapeValid(data)) blockers.push('invalid_change_set_shape');

  const riskIndex = loadCaseRisk(runDir);
  const affected = affectedCaseIds(data);
  const affectedSet = new Set(affected);

  /* 变更集告警：高风险 missing_code 升级为阻断，低风险保持告警。 */
  for (const warning of asStringArray(data['warnings'])) {
    if (warning.startsWith(MISSING_CODE_PREFIX)) {
      const caseId = warning.slice(MISSING_CODE_PREFIX.length).trim();
      if (!affectedSet.has(caseId)) continue;
      if (isHighRisk(riskIndex, caseId, true)) {
        blockers.push(warning);
      } else {
        warnings.push(warning);
      }
    } else if (
      warning.startsWith(CODE_CHANGED_PREFIX) ||
      warning.startsWith(UNMAPPED_PREFIX)
    ) {
      warnings.push(warning);
    }
  }

  /* 受影响集完整性：非 manual 的新增/变更用例必须有增量计划项。 */
  const incremental = readArtifact(runDir, INCREMENTAL_PLAN);
  const incrementalData = incremental.valid ? incremental.data : null;
  const planDispositions = loadPlanDispositions(runDir);

  const incrementalItems = new Map<string, string>();
  for (const item of asDictArray(incrementalData?.['items'])) {
    const caseId = nonEmptyString(item['case_id']);
    const disposition = nonEmptyString(item['automation_disposition']);
    if (caseId !== null) {
      incrementalItems.set(caseId, disposition ?? 'auto');
      if (disposition !== null) planDispositions.set(caseId, disposition);
    }
  }

  let missingPlanReported = false;
  for (const caseId of affected) {
    const disposition =
      planDispositions.get(caseId) ?? incrementalItems.get(caseId) ?? 'auto';
    if (disposition === 'manual') continue;
    if (!incremental.present) {
      if (!missingPlanReported) {
        blockers.push('missing_incremental_plan');
        missingPlanReported = true;
      }
      continue;
    }
    if (!incrementalItems.has(caseId)) {
      blockers.push(`affected_case_missing_from_incremental_plan: ${caseId}`);
    }
  }

  return finalize('E-C-G1', blockers, warnings);
}

/* ------------------------------------------------------------------ */
/* E-C-G2 增量代码有效                                                  */
/* ------------------------------------------------------------------ */

function checkIncrementalCodeValid(runDir: string): AutomationChangeGateResult {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const incremental = readArtifact(runDir, INCREMENTAL_PLAN);
  const manifest = readArtifact(runDir, CODE_MANIFEST);
  const changeSet = readArtifact(runDir, CHANGE_SET);

  if (!incremental.present) blockers.push('missing_incremental_plan');
  else if (!incremental.valid) blockers.push('invalid_incremental_plan');
  if (!manifest.present) blockers.push('missing_code_manifest');
  else if (!manifest.valid) blockers.push('invalid_code_manifest');

  const incrementalData = incremental.valid ? incremental.data : null;
  const manifestData = manifest.valid ? manifest.data : null;
  const hashes = manifestHashes(manifestData);

  /* 受影响项必须有清单条目；preserved 哈希必须与清单一致。 */
  const affectedArtifacts = new Set<string>();
  for (const item of asDictArray(incrementalData?.['items'])) {
    const artifact = nonEmptyString(item['code_artifact']);
    if (artifact === null) {
      blockers.push('invalid_incremental_plan_item');
      continue;
    }
    affectedArtifacts.add(artifact);
  }
  if (changeSet.valid && changeSet.data !== null && isDict(changeSet.data['code'])) {
    for (const artifact of asStringArray(changeSet.data['code']['affected'])) {
      affectedArtifacts.add(artifact);
    }
  }
  for (const artifact of [...affectedArtifacts].sort()) {
    if (!hashes.has(artifact)) {
      blockers.push(`affected_item_missing_from_manifest: ${artifact}`);
    }
  }

  for (const entry of asDictArray(incrementalData?.['preserved'])) {
    const artifact = nonEmptyString(entry['code_artifact']);
    if (artifact === null) continue;
    if (!hashes.has(artifact)) {
      blockers.push(`preserved_missing_from_manifest: ${artifact}`);
      continue;
    }
    const expected = nonEmptyString(entry['content_hash']);
    const current = hashes.get(artifact) ?? null;
    if (expected !== current) {
      blockers.push(`preserved_hash_mismatch: ${artifact}`);
    }
  }

  for (const artifact of asStringArray(incrementalData?.['removed_code'])) {
    if (hashes.has(artifact)) {
      blockers.push(`removed_code_still_present: ${artifact}`);
    }
  }

  /* 变更集告警：低风险 missing_code 与代码漂移只告警。 */
  if (changeSet.valid && changeSet.data !== null) {
    const riskIndex = loadCaseRisk(runDir);
    for (const warning of asStringArray(changeSet.data['warnings'])) {
      if (warning.startsWith(MISSING_CODE_PREFIX)) {
        const caseId = warning.slice(MISSING_CODE_PREFIX.length).trim();
        if (!isHighRisk(riskIndex, caseId, true)) warnings.push(warning);
      } else if (warning.startsWith(CODE_CHANGED_PREFIX)) {
        warnings.push(warning);
      }
    }
  }

  /* 静态校验：validateCode 失败即阻断。 */
  const validation = validateCode({ runDir });
  if (validation.status === 'fail' && validation.blockers.length === 0) {
    blockers.push('code_validation_failed');
  }
  for (const blocker of validation.blockers) {
    blockers.push(`code_validation: ${blocker}`);
  }
  for (const warning of validation.warnings) {
    warnings.push(`code_validation_warning: ${warning}`);
  }

  return finalize('E-C-G2', blockers, warnings);
}

/* ------------------------------------------------------------------ */
/* E-C-G3 回归执行证据                                                  */
/* ------------------------------------------------------------------ */

function checkRegressionExecution(runDir: string): AutomationChangeGateResult {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const execution = readArtifact(runDir, EXECUTION_REPORT);
  if (!execution.present) {
    return finalize('E-C-G3', ['missing_execution_report'], warnings);
  }
  if (!execution.valid || execution.data === null) {
    return finalize('E-C-G3', ['invalid_execution_report'], warnings);
  }

  const changeSet = readArtifact(runDir, CHANGE_SET);
  if (!changeSet.present) blockers.push('missing_change_set');
  else if (!changeSet.valid) blockers.push('invalid_change_set');

  const affected = affectedCaseIds(changeSet.valid ? changeSet.data : null);
  const affectedSet = new Set(affected);
  const run = latestRun(execution.data);
  const results = resultsByCase(run);

  /* 受影响集覆盖与结果分类。 */
  for (const caseId of affected) {
    const result = results.get(caseId);
    if (result === undefined) {
      blockers.push(`missing_result: ${caseId}`);
      continue;
    }

    const status = result['status'];
    if (status === 'blocked') {
      blockers.push(`blocked: ${caseId}`);
    }
    if (status === 'skipped') {
      if (nonEmptyString(result['skip_reason']) === null) {
        blockers.push(`missing_skip_reason: ${caseId}`);
      }
    }
    if (status === 'failed' || status === 'error') {
      const category = result['failure_category'];
      if (
        category === null ||
        category === undefined ||
        category === 'other'
      ) {
        blockers.push(`unclassified_failure: ${caseId}`);
      } else if (category === 'environment') {
        warnings.push(`environment_failure: ${caseId}`);
      }
    }
  }

  /* 未受影响用例无需重跑；报告里出现时只留备注。 */
  for (const caseId of results.keys()) {
    if (!affectedSet.has(caseId)) {
      warnings.push(`unaffected_case_rerun: ${caseId}`);
    }
  }

  /* flake：高风险且受影响阻断，其余仅告警。 */
  const flake = readArtifact(runDir, FLAKE_REPORT);
  if (flake.present && !flake.valid) {
    blockers.push('invalid_flake_report');
  } else {
    const riskIndex = loadCaseRisk(runDir);
    for (const entry of flakeEntries(flake.data)) {
      if (!isFlaky(entry)) continue;
      const caseId = flakeCaseId(entry);
      if (caseId === null) continue;
      if (flakeIsHighRisk(riskIndex, entry, caseId) && affectedSet.has(caseId)) {
        blockers.push(`flaky_high_priority: ${caseId}`);
      } else {
        warnings.push(`flaky_case: ${caseId}`);
      }
    }
  }

  return finalize('E-C-G3', blockers, warnings);
}

/* ------------------------------------------------------------------ */
/* E-C-G4 回归评审                                                      */
/* ------------------------------------------------------------------ */

/** 与 `automation-review-input` 完全一致：声明哈希优先，缺失时回退文件哈希。 */
function reviewInputHash(
  runDir: string,
  states: { plan: ArtifactState; manifest: ArtifactState; execution: ArtifactState },
): { hash: string | null; missing: string[] } {
  const hashOf = (name: string, state: ArtifactState): string | null => {
    const declared = state.data?.['content_hash'];
    if (typeof declared === 'string' && declared.trim() !== '') return declared;
    const path = artifactPath(runDir, name);
    return isFileLike(path) ? sha256File(path) : null;
  };

  const planHash = hashOf(AUTOMATION_PLAN, states.plan);
  const manifestHash = hashOf(CODE_MANIFEST, states.manifest);
  const executionHash = hashOf(EXECUTION_REPORT, states.execution);

  const missing: string[] = [];
  if (planHash === null) missing.push(AUTOMATION_PLAN);
  if (manifestHash === null) missing.push(CODE_MANIFEST);
  if (executionHash === null) missing.push(EXECUTION_REPORT);
  if (missing.length > 0) return { hash: null, missing };

  return {
    hash: sha256Text(
      canonicalJson({
        code_manifest_hash: manifestHash,
        execution_report_hash: executionHash,
        plan_hash: planHash,
      }),
    ),
    missing: [],
  };
}

function hasIsolationFinding(findings: Dict[]): boolean {
  return findings.some((finding) => {
    const code = finding['code'];
    const type = finding['type'];
    const message = finding['message'];
    return (
      /isolat/i.test(text(code)) ||
      /isolat/i.test(text(type)) ||
      /isolat|隔离/i.test(text(message))
    );
  });
}

function hasWaivingDisposition(obligation: Dict): boolean {
  const disposition = obligation['disposition'];
  if (typeof disposition === 'string') {
    if (WAIVING_DISPOSITIONS.has(disposition.trim().toLowerCase())) return true;
  }
  for (const key of ['waiver', 'waiver_id', 'waiver_ref', 'waiver_evidence']) {
    const value = obligation[key];
    if (typeof value === 'string' && value.trim() !== '') return true;
    if (value !== null && value !== undefined && value !== false && value !== '') {
      if (Array.isArray(value) && value.length > 0) return true;
      if (isDict(value) && Object.keys(value).length > 0) return true;
    }
  }
  return false;
}

function checkRegressionReview(runDir: string): AutomationChangeGateResult {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const review = readArtifact(runDir, REVIEW_REPORT);
  const changeSet = readArtifact(runDir, CHANGE_SET);
  const incremental = readArtifact(runDir, INCREMENTAL_PLAN);
  const plan = readArtifact(runDir, AUTOMATION_PLAN);
  const manifest = readArtifact(runDir, CODE_MANIFEST);
  const execution = readArtifact(runDir, EXECUTION_REPORT);
  const testCaseIr = readArtifact(runDir, TEST_CASE_IR);

  /* 必填输入与结构 ------------------------------------------------ */
  if (!review.present) {
    blockers.push('missing_automation_review_report');
  } else if (!review.valid) {
    blockers.push('invalid_automation_review_report');
  }
  if (!changeSet.present) blockers.push('missing_change_set');
  else if (!changeSet.valid) blockers.push('invalid_change_set');
  if (!incremental.present) blockers.push('missing_incremental_plan');
  else if (!incremental.valid) blockers.push('invalid_incremental_plan');
  if (!plan.present) blockers.push('missing_automation_plan_ir');
  else if (!plan.valid) blockers.push('invalid_automation_plan_ir');
  if (!manifest.present) blockers.push('missing_code_manifest');
  else if (!manifest.valid) blockers.push('invalid_code_manifest');
  if (!execution.present) blockers.push('missing_execution_report_ir');
  else if (!execution.valid) blockers.push('invalid_execution_report_ir');
  if (!testCaseIr.present) blockers.push('missing_test_case_ir');
  else if (!testCaseIr.valid) blockers.push('invalid_test_case_ir');

  const reviewData = review.valid ? review.data : null;
  const changeSetData = changeSet.valid ? changeSet.data : null;
  const incrementalData = incremental.valid ? incremental.data : null;
  const planData = plan.valid ? plan.data : null;
  const manifestData = manifest.valid ? manifest.data : null;
  const executionData = execution.valid ? execution.data : null;

  /* 评审结论、输入哈希与 findings --------------------------------- */
  if (reviewData !== null) {
    const verdict = reviewData['verdict'];
    if (verdict !== 'pass') {
      blockers.push(`review_verdict_not_pass: ${text(verdict) || '<missing>'}`);
    }

    const expected = reviewInputHash(runDir, {
      plan,
      manifest,
      execution,
    });
    const declaredHash = reviewData['input_manifest_hash'];
    if (expected.hash === null) {
      for (const missing of expected.missing) {
        blockers.push(`missing_input_artifact: ${missing}`);
      }
    } else if (nonEmptyString(declaredHash) === null) {
      blockers.push('review_input_hash_missing');
    } else if (declaredHash !== expected.hash) {
      blockers.push('review_input_hash_mismatch');
    }

    const findings = asDictArray(reviewData['findings']);
    for (const finding of findings) {
      const severity = text(finding['severity']).toLowerCase();
      const code = text(finding['code'] || finding['type'] || 'unknown');
      const message = text(finding['message']).trim();
      const detail = message ? `${code}: ${message}` : code;
      if (severity === 'blocker') {
        blockers.push(`review_finding_blocker: ${detail}`);
      } else if (severity === 'warning') {
        warnings.push(`review_finding_warning: ${detail}`);
      }
    }
    if (!hasIsolationFinding(findings)) {
      warnings.push('review_isolation_manual');
    }
  }

  /* 未受影响资产必须与基线哈希一致 -------------------------------- */
  const hashes = manifestHashes(manifestData);
  if (changeSetData !== null && isDict(changeSetData['code'])) {
    for (const entry of asDictArray(changeSetData['code']['unaffected'])) {
      const path = nonEmptyString(entry['path']);
      if (path === null) continue;
      const baseline =
        nonEmptyString(entry['baseline_content_hash']) ??
        nonEmptyString(entry['content_hash']);
      const current = hashes.get(path) ?? null;
      if (current === null) {
        blockers.push(`unaffected_hash_missing: ${path}`);
      } else if (baseline !== null && current !== baseline) {
        blockers.push(`unaffected_hash_drift: ${path}`);
      }
    }
  }

  /* 受影响高风险用例：passed、无 skip、无 flake ------------------- */
  const affected = affectedCaseIds(changeSetData);
  const affectedSet = new Set(affected);
  const riskIndex = loadCaseRisk(runDir);
  const run = latestRun(executionData);
  const passed = passedCaseIds(run);
  const artifacts = caseArtifactIndex(
    runDir,
    incrementalData,
    planData,
    manifestData,
  );

  for (const caseId of affected) {
    const high = isHighRisk(riskIndex, caseId, true);
    const artifact = artifacts.byCase.get(caseId);
    const source =
      artifact !== undefined
        ? readCodeArtifact(artifacts.codeRoot, artifact)
        : null;
    const hasSkip = source !== null && SKIP_RE.test(source);

    if (high) {
      if (!passed.has(caseId)) blockers.push(`case_not_passed: ${caseId}`);
      if (hasSkip) blockers.push(`case_has_skip: ${caseId}`);
    } else if (hasSkip) {
      warnings.push(`stub_low_priority: ${caseId}`);
    }
  }

  /* flake ---------------------------------------------------------- */
  const flake = readArtifact(runDir, FLAKE_REPORT);
  if (flake.present && !flake.valid) {
    blockers.push('invalid_flake_report');
  } else {
    for (const entry of flakeEntries(flake.data)) {
      if (!isFlaky(entry)) continue;
      const caseId = flakeCaseId(entry);
      if (caseId === null) continue;
      if (flakeIsHighRisk(riskIndex, entry, caseId) && affectedSet.has(caseId)) {
        blockers.push(`flaky_high_priority: ${caseId}`);
      } else if (flakeIsHighRisk(riskIndex, entry, caseId)) {
        warnings.push(`flaky_high_priority: ${caseId}`);
      } else {
        warnings.push(`flaky_low_priority: ${caseId}`);
      }
    }
  }

  /* 自动化覆盖义务 ------------------------------------------------- */
  const coverage = readArtifact(runDir, COVERAGE);
  if (coverage.present && !coverage.valid) {
    blockers.push('invalid_automation_coverage_ir');
  } else if (coverage.data !== null) {
    const primary = asDictArray(coverage.data['obligations']);
    const obligations =
      primary.length > 0
        ? primary
        : asDictArray(coverage.data['coverage_obligations']);
    for (const obligation of obligations) {
      const risk = text(obligation['risk_level'] || obligation['risk']);
      if (!HIGH_RISK.has(risk) || obligation['verified'] === true) continue;
      if (hasWaivingDisposition(obligation)) continue;
      const obligationId = text(
        obligation['obligation_id'] || obligation['id'] || '<unknown>',
      );
      blockers.push(`coverage_unverified: ${obligationId}`);
    }
  }

  return finalize('E-C-G4', blockers, warnings);
}

/* ------------------------------------------------------------------ */
/* 入口                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 计算单个 E-C 变更门禁。`checked_at` 是唯一的非确定性字段；所有判定只依赖
 * run 目录中的产物，相同输入产生相同结果。
 */
export function checkAutomationChangeGate(
  runDir: string,
  gate: AutomationChangeGate,
): AutomationChangeGateResult {
  const resolved = resolve(runDir);
  switch (gate) {
    case 'E-C-G1':
      return checkChangeSetReady(resolved);
    case 'E-C-G2':
      return checkIncrementalCodeValid(resolved);
    case 'E-C-G3':
      return checkRegressionExecution(resolved);
    case 'E-C-G4':
      return checkRegressionReview(resolved);
    default: {
      const exhaustive: never = gate;
      throw new Error(`unknown automation change gate: ${String(exhaustive)}`);
    }
  }
}
