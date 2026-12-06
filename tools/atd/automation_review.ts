/**
 * E-G4 自动化代码独立评审门禁（P5-A）。
 *
 * 评审本身由独立评审代理完成；本模块只校验评审报告的结构与机器可验证
 * 证据：输入清单哈希、最新执行结果、隐藏 skip、flake、覆盖义务。
 * 自由文本结论不采信，门禁只由工具平面计算。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  utcNow,
} from './common.js';
import { validateCode } from './code_validate.js';
import { isWithin } from './security.js';

type Dict = Record<string, unknown>;

export interface AutomationReviewGateResult {
  gate: 'E-G4';
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
}

export interface AutomationReviewGateOptions {
  /**
   * 只要求这些用例必须有 passed 结果（增量门禁 E-C-G4 用它把 `case_not_passed`
   * 收窄到受影响用例），并把覆盖义务检查收窄到与这些用例关联的义务。
   * 缺省沿用高风险（P0/P1）口径并检查全部覆盖义务。它不会放宽评审结论、
   * findings、输入哈希、静态校验或 flake 检查。
   */
  requiredCaseIds?: string[];
}

const ARTIFACTS_DIR = 'artifacts';
const REVIEW_REPORT = 'automation-review-report.json';
const CODE_MANIFEST = 'code-manifest.json';
const EXECUTION_REPORT = 'execution-report-ir.json';
const PLAN = 'automation-plan-ir.json';
const TEST_CASE = 'test-case-ir.json';
const FLAKE_REPORT = 'flake-report-ir.json';
const COVERAGE = 'automation-coverage-ir.json';

const HIGH_PRIORITY = new Set(['P0', 'P1']);
const HIGH_RISK = new Set(['HIGH', 'CRITICAL']);
const WAIVING_DISPOSITIONS = new Set(['covered', 'waived', 'not_applicable']);
const SKIP_RE = /pytest\s*\.\s*skip\s*\(/;

interface ArtifactState {
  present: boolean;
  valid: boolean;
  data: Dict | null;
}

interface HashResult {
  hash: string | null;
  missing: string[];
}

export interface AutomationReviewInput {
  /** 评审报告必须绑定的 `input_manifest_hash`；输入缺失时为 null。 */
  hash: string | null;
  /** 需要写入该哈希的评审报告路径。 */
  path: string;
  missing: string[];
}

function artifactPath(runDir: string, name: string): string {
  return join(runDir, ARTIFACTS_DIR, name);
}

function isFileLike(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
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

function contentHashOf(runDir: string, name: string, state: ArtifactState): string | null {
  const declared = state.data?.['content_hash'];
  if (typeof declared === 'string' && declared.trim() !== '') return declared;
  const path = artifactPath(runDir, name);
  return isFileLike(path) ? sha256File(path) : null;
}

/** 计算评审报告必须绑定的输入哈希；任一输入缺失时返回缺失清单。 */
function expectedInputHash(
  runDir: string,
  inputs: { plan: ArtifactState; manifest: ArtifactState; execution: ArtifactState },
): HashResult {
  const planHash = contentHashOf(runDir, PLAN, inputs.plan);
  const manifestHash = contentHashOf(runDir, CODE_MANIFEST, inputs.manifest);
  const executionHash = contentHashOf(runDir, EXECUTION_REPORT, inputs.execution);
  const missing: string[] = [];
  if (planHash === null) missing.push('automation-plan-ir.json');
  if (manifestHash === null) missing.push('code-manifest.json');
  if (executionHash === null) missing.push('execution-report-ir.json');
  if (missing.length > 0) return { hash: null, missing };
  const hash = sha256Text(
    canonicalJson({
      code_manifest_hash: manifestHash,
      execution_report_hash: executionHash,
      plan_hash: planHash,
    }),
  );
  return { hash, missing: [] };
}

/**
 * 计算评审报告必须绑定的输入哈希，并给出需要绑定它的报告路径。
 *
 * 这是 `expectedInputHash` 的公开入口，供 E-G5 发布门禁与 CLI 复用，避免
 * 评审报告与门禁各自维护一份哈希口径。
 */
export function automationReviewInputHash(
  runDirInput: string,
): AutomationReviewInput {
  const runDir = resolve(runDirInput);
  const plan = readArtifact(runDir, PLAN);
  const manifest = readArtifact(runDir, CODE_MANIFEST);
  const execution = readArtifact(runDir, EXECUTION_REPORT);
  const { hash, missing } = expectedInputHash(runDir, {
    plan,
    manifest,
    execution,
  });
  return { hash, path: artifactPath(runDir, REVIEW_REPORT), missing };
}

function dictArray(value: unknown): Dict[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDict);
}

/** `runs` 按最新 `finished_at` 选取；时间相同取后出现者。 */
function latestRun(report: Dict | null): Dict | null {
  if (!report) return null;
  const runs = dictArray(report['runs']);
  if (runs.length === 0) return null;
  let best = runs[0];
  let bestKey = String(best['finished_at'] ?? '');
  for (let index = 1; index < runs.length; index += 1) {
    const key = String(runs[index]['finished_at'] ?? '');
    if (key >= bestKey) {
      best = runs[index];
      bestKey = key;
    }
  }
  return best;
}

function passedCaseIds(run: Dict | null): Set<string> {
  const passed = new Set<string>();
  if (!run) return passed;
  for (const result of dictArray(run['results'])) {
    const caseId = result['case_id'];
    if (typeof caseId === 'string' && result['status'] === 'passed') {
      passed.add(caseId);
    }
  }
  return passed;
}

function priorityIndex(testCaseIr: Dict | null): Map<string, string> {
  const index = new Map<string, string>();
  if (!testCaseIr) return index;
  for (const testCase of dictArray(testCaseIr['test_cases'])) {
    const caseId = testCase['case_id'];
    const priority = testCase['priority'];
    if (typeof caseId === 'string' && typeof priority === 'string') {
      index.set(caseId, priority);
    }
  }
  return index;
}

/** case_id → 代码产物相对路径：优先 plan，其次 manifest 的 source_case_ids。 */
function caseArtifactIndex(
  plan: Dict | null,
  manifest: Dict | null,
): Map<string, string> {
  const index = new Map<string, string>();
  if (plan) {
    for (const item of dictArray(plan['items'])) {
      const caseId = item['case_id'];
      const artifact = item['code_artifact'];
      if (typeof caseId === 'string' && typeof artifact === 'string' && artifact) {
        index.set(caseId, artifact);
      }
    }
  }
  if (manifest) {
    for (const artifact of dictArray(manifest['artifacts'])) {
      const path = artifact['path'];
      if (typeof path !== 'string' || !path) continue;
      const sourceCaseIds = Array.isArray(artifact['source_case_ids'])
        ? artifact['source_case_ids']
        : [];
      for (const caseId of sourceCaseIds) {
        if (typeof caseId === 'string' && !index.has(caseId)) {
          index.set(caseId, path);
        }
      }
    }
  }
  return index;
}

function codeRootOf(runDir: string, plan: Dict | null, manifest: Dict | null): string {
  for (const candidate of [plan?.['code_root'], manifest?.['code_root']]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return resolve(runDir, candidate);
    }
  }
  return join(runDir, 'workspace', 'code');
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

function flakeEntries(report: Dict | null): Dict[] {
  if (!report) return [];
  for (const key of ['cases', 'results', 'entries', 'flakes', 'findings']) {
    const rows = dictArray(report[key]);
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

function coverageObligations(report: Dict | null): Dict[] {
  if (!report) return [];
  for (const key of ['obligations', 'coverage_obligations']) {
    const rows = dictArray(report[key]);
    if (rows.length > 0) return rows;
  }
  return [];
}

/**
 * 增量评审只重新核实与受影响用例关联的覆盖义务；未受影响义务由已封存基线
 * 承担，不要求本次重跑。义务未声明 `case_ids` 时无法证明它属于“未受影响”，
 * 按受影响处理（fail closed），防止删除字段绕过核实。
 */
function obligationAffectsCases(
  obligation: Dict,
  requiredCaseIds: Set<string>,
): boolean {
  const declared = obligation['case_ids'];
  if (!Array.isArray(declared) || declared.length === 0) return true;
  return declared.some(
    (caseId) =>
      typeof caseId === 'string' && requiredCaseIds.has(caseId),
  );
}

function nonEmpty(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return value !== null && value !== undefined;
}

/**
 * 可替代 `verified` 的处置证据：合法的 disposition，或显式 waiver 引用。
 * `pending` / `unresolved` 不算处置完成。
 */
function hasDispositionEvidence(obligation: Dict): boolean {
  const disposition = obligation['disposition'];
  if (typeof disposition === 'string') {
    const value = disposition.trim().toLowerCase();
    if (value !== '' && !['pending', 'unresolved'].includes(value)) return true;
  } else if (nonEmpty(disposition)) {
    return true;
  }
  for (const key of ['waiver', 'waiver_id', 'waiver_ref', 'waiver_evidence']) {
    if (nonEmpty(obligation[key])) return true;
  }
  return false;
}

/** 评审通过时，缺省的隔离/关键字复用检查由人工负责，只发静态警告。 */
function hasIsolationFinding(findings: Dict[]): boolean {
  return findings.some((finding) => {
    const code = finding['code'];
    const type = finding['type'];
    const message = finding['message'];
    return (
      /isolat/i.test(String(code ?? '')) ||
      /isolat/i.test(String(type ?? '')) ||
      /isolat|隔离/i.test(String(message ?? ''))
    );
  });
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * 计算 E-G4 门禁结果。只读取 run 目录、调用既有 `validateCode`，不执行 Python，
 * 也不写 `gates/E-G4.json`（由调用方负责）。
 */
export function checkAutomationReviewGate(
  runDirInput: string,
  options: AutomationReviewGateOptions = {},
): AutomationReviewGateResult {
  const runDir = resolve(runDirInput);
  const blockers: string[] = [];
  const warnings: string[] = [];

  const review = readArtifact(runDir, REVIEW_REPORT);
  const plan = readArtifact(runDir, PLAN);
  const manifest = readArtifact(runDir, CODE_MANIFEST);
  const execution = readArtifact(runDir, EXECUTION_REPORT);
  const testCaseIr = readArtifact(runDir, TEST_CASE);

  /* 必填输入与结构 ------------------------------------------------ */
  if (!review.present) {
    blockers.push(`missing_automation_review_report`);
  } else if (!review.valid) {
    blockers.push(`invalid_automation_review_report`);
  }
  if (!plan.present) blockers.push('missing_automation_plan_ir');
  else if (!plan.valid) blockers.push('invalid_automation_plan_ir');
  if (!manifest.present) blockers.push('missing_code_manifest');
  else if (!manifest.valid) blockers.push('invalid_code_manifest');
  if (!execution.present) blockers.push('missing_execution_report_ir');
  else if (!execution.valid) blockers.push('invalid_execution_report_ir');
  if (!testCaseIr.present) blockers.push('missing_test_case_ir');
  else if (!testCaseIr.valid) blockers.push('invalid_test_case_ir');

  const reviewData = review.valid ? review.data : null;

  /* 评审结论 ------------------------------------------------------ */
  if (reviewData) {
    const verdict = reviewData['verdict'];
    if (verdict !== 'pass') {
      blockers.push(`review_verdict_not_pass: ${String(verdict ?? '<missing>')}`);
    }

    const expected = automationReviewInputHash(runDir);
    const declaredHash = reviewData['input_manifest_hash'];
    if (expected.hash === null) {
      for (const missing of expected.missing) {
        blockers.push(`missing_input_artifact: ${missing}`);
      }
    } else if (typeof declaredHash !== 'string' || declaredHash.trim() === '') {
      blockers.push('review_input_hash_missing');
    } else if (declaredHash !== expected.hash) {
      blockers.push('review_input_hash_mismatch');
    }

    const findings = dictArray(reviewData['findings']);
    for (const finding of findings) {
      const severity = String(finding['severity'] ?? '').toLowerCase();
      const code = String(finding['code'] ?? finding['type'] ?? 'unknown');
      const message = String(finding['message'] ?? '').trim();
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

  /* 静态代码校验 -------------------------------------------------- */
  // 门禁只读：不得在校验后推进 manifest 状态，否则会在 input_manifest_hash
  // 绑定之后改变清单哈希，导致后续门禁（或重复 E-G4）误报哈希漂移。
  const validation = validateCode({ runDir, updateStatus: false });
  for (const blocker of validation.blockers) {
    blockers.push(`code_validation: ${blocker}`);
  }
  for (const warning of validation.warnings) {
    warnings.push(`code_validation_warning: ${warning}`);
  }

  /* 执行结果、隐藏 skip 与优先级 ---------------------------------- */
  const priorities = priorityIndex(testCaseIr.data);
  const caseArtifacts = caseArtifactIndex(plan.data, manifest.data);
  const codeRoot = codeRootOf(runDir, plan.data, manifest.data);
  const passed = passedCaseIds(latestRun(execution.data));

  // `requiredCaseIds` 存在时，`case_not_passed` 只检查这些用例（增量门禁只
  // 要求受影响用例）；缺省仍按高风险（P0/P1）口径。其余检查不因此放宽。
  const requiredCaseIds =
    options.requiredCaseIds === undefined
      ? null
      : new Set(options.requiredCaseIds);

  for (const testCase of dictArray(testCaseIr.data?.['test_cases'])) {
    const caseId = testCase['case_id'];
    const priority = testCase['priority'];
    if (typeof caseId !== 'string') continue;
    const highPriority = HIGH_PRIORITY.has(String(priority));

    const requiresPassed =
      requiredCaseIds === null ? highPriority : requiredCaseIds.has(caseId);
    if (requiresPassed && !passed.has(caseId)) {
      blockers.push(`case_not_passed: ${caseId}`);
    }

    if (!highPriority) continue;
    const artifact = caseArtifacts.get(caseId);
    if (artifact) {
      const source = readCodeArtifact(codeRoot, artifact);
      if (source === null) {
        warnings.push(`case_artifact_unreadable: ${caseId}`);
      } else if (SKIP_RE.test(source)) {
        blockers.push(`case_has_skip: ${caseId}`);
      }
    }
  }

  for (const testCase of dictArray(testCaseIr.data?.['test_cases'])) {
    const caseId = testCase['case_id'];
    const priority = testCase['priority'];
    if (typeof caseId !== 'string' || HIGH_PRIORITY.has(String(priority))) continue;
    const artifact = caseArtifacts.get(caseId);
    if (!artifact) continue;
    const source = readCodeArtifact(codeRoot, artifact);
    if (source !== null && SKIP_RE.test(source)) {
      warnings.push(`stub_low_priority: ${caseId}`);
    }
  }

  /* flake ---------------------------------------------------------- */
  const flake = readArtifact(runDir, FLAKE_REPORT);
  if (flake.present && !flake.valid) {
    blockers.push('invalid_flake_report_ir');
  } else {
    for (const entry of flakeEntries(flake.data)) {
      if (!isFlaky(entry)) continue;
      const caseId = String(
        entry['case_id'] ?? entry['test_case_id'] ?? '<unknown>',
      );
      const risk = String(entry['risk'] ?? '').toLowerCase();
      const priority = String(
        entry['priority'] ??
          priorities.get(caseId) ??
          (risk === 'high' ? 'P1' : 'P3'),
      );
      if (HIGH_PRIORITY.has(priority)) {
        blockers.push(`flaky_high_priority: ${caseId}`);
      } else {
        warnings.push(`flaky_low_priority: ${caseId}`);
      }
    }
  }

  /* 自动化覆盖义务 ------------------------------------------------- */
  const coverage = readArtifact(runDir, COVERAGE);
  if (coverage.present && !coverage.valid) {
    blockers.push('invalid_automation_coverage_ir');
  } else {
    for (const obligation of coverageObligations(coverage.data)) {
      // 增量评审（requiredCaseIds 存在）只要求受影响义务本次核实；未受影响
      // 义务沿用基线状态，不得因缺少本次执行证据而阻断。
      if (
        requiredCaseIds !== null &&
        !obligationAffectsCases(obligation, requiredCaseIds)
      ) {
        continue;
      }
      const risk = String(obligation['risk_level'] ?? obligation['risk'] ?? '');
      if (!HIGH_RISK.has(risk) || obligation['verified'] === true) continue;
      if (hasDispositionEvidence(obligation)) continue;
      const obligationId = String(
        obligation['obligation_id'] ?? obligation['id'] ?? '<unknown>',
      );
      blockers.push(`coverage_unverified: ${obligationId}`);
    }
  }

  const finalBlockers = dedupe(blockers);
  return {
    gate: 'E-G4',
    status: finalBlockers.length === 0 ? 'pass' : 'fail',
    blockers: finalBlockers,
    warnings: dedupe(warnings),
    checked_at: utcNow(),
  };
}
