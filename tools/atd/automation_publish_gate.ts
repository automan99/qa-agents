/**
 * E-G5 / E-C-G5 自动化发布门禁。
 *
 * 发布前必须证明：评审门禁通过且评审报告绑定了当前输入哈希、执行证据符合
 * `assurance_scope`、代码静态校验通过、覆盖义务已核实、自动化产物已批准、
 * 没有未决决策。门禁只读取 run 目录与既有工具平面，不执行 Python。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { isDict, loadJson, utcNow } from './common.js';
import {
  hasLegalCoverageEvidence,
  readCoverageEvidenceContext,
  validateAutomationCoverageReport,
} from './automation_coverage.js';
import {
  automationGateFor,
  readAutomationProfile,
} from './automation_profile.js';
import type { AutomationProfile } from './automation_profile.js';
import { automationReviewInputHash } from './automation_review.js';
import { checkAutomationCodeGate, isStubSource } from './code_validate.js';
import { listDecisions } from './decisions.js';
import { checkExecutionGate } from './execution_record.js';
import { isWithin } from './security.js';

type Dict = Record<string, unknown>;

export interface AutomationPublishGateOptions {
  runDir: string;
  gate?: 'E-G5' | 'E-C-G5';
  /** 增量封存/发布所需基线；E-C-G5 后续切片使用。 */
  baselineDir?: string;
  /** E-C-G5：只要求这些受影响用例有结果；E-G5 忽略，始终检查全部计划用例。 */
  requiredCaseIds?: string[];
  /**
   * 覆盖 assurance scope；仅当 run.json **显式声明**了 `assurance_scope` 时
   * 才被采纳，且不能把 `assurance` 降级为 `contract`。run.json 缺失该字段时
   * 一律按 `assurance` 处理，选项被忽略并告警。
   */
  assuranceScope?: 'contract' | 'assurance';
}

export interface AutomationPublishGateResult {
  gate: string;
  status: 'pass' | 'fail';
  blockers: string[];
  warnings: string[];
  checked_at: string;
  assurance_scope: string;
  assurance_open: boolean;
}

const ARTIFACTS_DIR = 'artifacts';
const RUN_FILE = 'run.json';
const REVIEW_REPORT = 'automation-review-report.json';
const COVERAGE = 'automation-coverage-ir.json';

const HIGH_RISK = new Set(['HIGH', 'CRITICAL']);

/** E-G5 要求已批准的自动化产物：label 仅用于可读性。 */
const APPROVED_ARTIFACTS: ReadonlyArray<readonly [string, string]> = [
  ['code_manifest', 'code-manifest.json'],
  ['execution_report_ir', 'execution-report-ir.json'],
  ['automation_review_report', 'automation-review-report.json'],
  ['automation_coverage_ir', 'automation-coverage-ir.json'],
];

/**
 * 未验证义务的合法替代证据由 `automation_coverage.hasLegalCoverageEvidence`
 * 统一判定：disposition 本身（含 covered/point_covered）永远不算证据。
 */

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function readJsonIfFile(path: string): Dict | null {
  if (!isFile(path)) return null;
  try {
    return loadJson(path);
  } catch {
    return null;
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

function riskLevelOf(obligation: Dict): string {
  return String(
    obligation['risk_level'] ?? obligation['risk'] ?? '',
  ).toUpperCase();
}

/** run 是否声明使用合成义务（测试/局部运行，无设计台账可比对）。
 *
 * 该豁免必须同时满足两个工具侧条件：
 * - run.json 显式声明 `obligation_source='synthetic'`；
 * - coverage IR 带有工具写入的 `synthetic_obligations=true`（只有显式传入
 *   buildAutomationCoverage 的夹具开关才会写入）。
 *
 * 普通用户仅编辑 run.json 无法自豁免。
 */
function declaresSyntheticObligations(run: Dict | null, coverage: Dict | null): boolean {
  return (
    run !== null &&
    run['obligation_source'] === 'synthetic' &&
    coverage !== null &&
    coverage['synthetic_obligations'] === true
  );
}

/**
 * 从设计台账行读取权威的用例绑定：顶层 `case_ids` 与
 * `covered_by.test_case_ids` 都算。空绑定不构成约束。
 */
function ledgerBoundCaseIds(row: Dict): Set<string> {
  const bound = new Set<string>();
  for (const caseId of stringArray(row['case_ids'])) bound.add(caseId);
  const coveredBy = isDict(row['covered_by']) ? row['covered_by'] : {};
  for (const caseId of stringArray(coveredBy['test_case_ids'])) bound.add(caseId);
  return bound;
}

/**
 * 计算本次增量真正受影响的义务集合。锚定顺序（并集，任一命中即受影响）：
 * 1. 设计台账 `coverage-obligation-ir.json` 的用例绑定；
 * 2. test-case-ir 中受影响用例的 `coverage_obligation_ids`；
 * 3. coverage IR 自报的 case_ids（仅当以上权威来源都未命中时兜底）。
 *
 * coverage IR 的 case_ids 可被实现者改写，因此不能作为唯一依据；并集保证
 * 把受影响义务改标到未受影响用例也无法跳过核实。
 */
function affectedObligationIdsFor(
  runDir: string,
  ledger: Dict | null,
  affectedCaseIds: Set<string>,
): Set<string> {
  const ids = new Set<string>();

  for (const row of dictArray(ledger?.['obligations'])) {
    const obligationId = nonEmptyString(row['obligation_id']);
    if (obligationId === null) continue;
    if ([...ledgerBoundCaseIds(row)].some((caseId) => affectedCaseIds.has(caseId))) {
      ids.add(obligationId);
    }
  }

  const testCaseIr = readJsonIfFile(
    join(runDir, ARTIFACTS_DIR, 'test-case-ir.json'),
  );
  for (const testCase of dictArray(testCaseIr?.['test_cases'])) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId === null || !affectedCaseIds.has(caseId)) continue;
    for (const obligationId of stringArray(testCase['coverage_obligation_ids'])) {
      ids.add(obligationId);
    }
  }

  return ids;
}

/**
 * E-C-G5 只重新核实与受影响用例关联的覆盖义务；未受影响义务沿用已封存
 * 基线的状态。义务未声明 `case_ids` 时无法证明它属于“未受影响”，按受影响
 * 处理（fail closed），防止删除字段绕过核实。
 */
function obligationAffectsCases(
  obligation: Dict,
  affectedCaseIds: Set<string>,
): boolean {
  const declared = obligation['case_ids'];
  if (!Array.isArray(declared) || declared.length === 0) return true;
  return declared.some(
    (caseId) => typeof caseId === 'string' && affectedCaseIds.has(caseId),
  );
}

/** 门禁通过：run.json 已登记 pass，或 `gates/<gate>.json` 的 status 为 pass。 */
function gatePassed(runDir: string, run: Dict, gate: string): boolean {
  const gates = run['gates'];
  if (isDict(gates) && gates[gate] === 'pass') return true;
  const file = readJsonIfFile(join(runDir, 'gates', `${gate}.json`));
  return file !== null && file['status'] === 'pass';
}

/**
 * `run.json.assurance_scope` 是权威值。缺失或非法返回 null（由调用方按
 * `assurance` 处理）；只有显式声明 `contract` 才进入契约模式。
 */
function declaredAssuranceScopeOf(run: Dict): 'contract' | 'assurance' | null {
  const value = run['assurance_scope'];
  if (value === 'contract') return 'contract';
  if (value === 'assurance') return 'assurance';
  return null;
}

/** 读取计划中的用例 ID；计划缺失时返回 null。 */
function planCaseIds(runDir: string): Set<string> | null {
  const plan = readJsonIfFile(
    join(runDir, ARTIFACTS_DIR, 'automation-plan-ir.json'),
  );
  if (plan === null) return null;
  const ids = new Set<string>();
  for (const item of dictArray(plan['items'])) {
    const caseId = item['case_id'];
    if (typeof caseId === 'string' && caseId.trim() !== '') ids.add(caseId);
  }
  return ids;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

/** code-manifest 声明的代码根；缺失时退回默认 `workspace/code`。 */
function manifestCodeRoot(runDir: string, manifest: Dict | null): string {
  const declared = manifest?.['code_root'];
  return typeof declared === 'string' && declared.trim() !== ''
    ? resolve(runDir, declared)
    : join(runDir, 'workspace', 'code');
}

/**
 * 计算 E-G5 / E-C-G5 发布门禁。结果不落盘，由 CLI 写 `gates/<gate>.json`
 * 并调用 `recordGate`。
 */
export function checkAutomationPublishGate(
  options: AutomationPublishGateOptions,
): AutomationPublishGateResult {
  const runDir = resolve(options.runDir);
  const blockers: string[] = [];
  const warnings: string[] = [];

  /* 1. run.json 与自动化剖面 --------------------------------------- */
  const run = readJsonIfFile(join(runDir, RUN_FILE));
  const profile: AutomationProfile | null =
    run === null ? null : readAutomationProfile(run);
  // 以 publish 门禁是否可用判断自动化是否“生效”，避免 enabled=true,
  // scope=off 时出现门禁与证据错位（Task 2 评审结论）。
  const publishGate = automationGateFor(profile, 'publish');
  if (publishGate === null) blockers.push('automation_not_enabled');
  const gate = options.gate ?? publishGate ?? 'E-G5';

  // run.json 显式声明的 scope 是权威值。缺失时按 assurance 处理（fail closed）；
  // 外部选项只在 run.json 显式声明后才被采纳，且只能补缺、不能降级。
  const declaredScope = run === null ? null : declaredAssuranceScopeOf(run);
  let assuranceScope: 'contract' | 'assurance';
  if (declaredScope !== null) {
    assuranceScope = declaredScope;
    if (
      options.assuranceScope !== undefined &&
      options.assuranceScope !== declaredScope
    ) {
      warnings.push('assurance_scope_option_ignored');
    }
  } else {
    assuranceScope = 'assurance';
    if (options.assuranceScope !== undefined) {
      warnings.push('assurance_scope_option_requires_run_declaration');
    }
  }
  const assuranceOpen = assuranceScope === 'contract';

  /* 2. 对应评审门禁 ------------------------------------------------ */
  const reviewGate = gate === 'E-C-G5' ? 'E-C-G4' : 'E-G4';
  if (run === null) {
    blockers.push('missing_run_json');
  } else if (!gatePassed(runDir, run, reviewGate)) {
    blockers.push(`review_gate_not_pass: ${reviewGate}`);
  }

  /* 3. 评审报告结论与输入哈希 -------------------------------------- */
  const review = readJsonIfFile(join(runDir, ARTIFACTS_DIR, REVIEW_REPORT));
  if (review === null) {
    blockers.push('missing_automation_review_report');
  } else {
    const verdict = review['verdict'];
    if (verdict !== 'pass') {
      blockers.push(`review_verdict_not_pass: ${String(verdict ?? '<missing>')}`);
    }
    for (const finding of dictArray(review['findings'])) {
      if (String(finding['severity'] ?? '').toLowerCase() !== 'blocker') continue;
      const code = String(finding['code'] ?? finding['type'] ?? 'unknown');
      blockers.push(`review_finding_blocker: ${code}`);
    }

    const expected = automationReviewInputHash(runDir);
    const declared = review['input_manifest_hash'];
    if (expected.hash === null) {
      for (const missing of expected.missing) {
        blockers.push(`missing_input_artifact: ${missing}`);
      }
    } else if (typeof declared !== 'string' || declared.trim() === '') {
      blockers.push('review_input_hash_missing');
    } else if (declared !== expected.hash) {
      blockers.push('review_input_hash_mismatch');
    }
  }

  /* 4. 执行证据 ---------------------------------------------------- */
  // 只有 E-C-G5（增量发布）允许把检查收窄到受影响用例。E-G5 必须检查全部
  // 计划用例，忽略 requiredCaseIds；增量场景也不接受空列表。
  let requiredCaseIds: string[] | undefined;
  if (gate === 'E-C-G5') {
    if (options.requiredCaseIds !== undefined) {
      const normalized = [
        ...new Set(
          options.requiredCaseIds
            .map((id) => id.trim())
            .filter((id) => id.length > 0),
        ),
      ];
      if (normalized.length === 0) {
        blockers.push('required_case_ids_empty');
      } else {
        const planned = planCaseIds(runDir);
        if (planned === null) {
          blockers.push('missing_automation_plan');
        } else {
          for (const caseId of normalized) {
            if (!planned.has(caseId)) {
              blockers.push(`required_case_ids_not_in_plan: ${caseId}`);
            }
          }
          requiredCaseIds = normalized;
        }
      }
    }
  } else if (options.requiredCaseIds !== undefined) {
    warnings.push('required_case_ids_ignored');
  }

  const execution = checkExecutionGate(runDir, {
    allowMock: assuranceOpen,
    ...(requiredCaseIds !== undefined ? { requiredCaseIds } : {}),
  });
  blockers.push(...execution.blockers);
  warnings.push(...execution.warnings);

  /* 5. 代码静态校验 ------------------------------------------------ */
  const code = checkAutomationCodeGate(runDir);
  blockers.push(...code.blockers);
  warnings.push(...code.warnings);

  /* 5b. assurance：计划代码必须 validated|verified 且不得是 stub --- */
  if (assuranceScope === 'assurance') {
    const manifest = readJsonIfFile(
      join(runDir, ARTIFACTS_DIR, 'code-manifest.json'),
    );
    const codeRoot = manifestCodeRoot(runDir, manifest);

    // 清单是代码文件的权威登记；计划项必须全部登记在册，否则可以靠删除
    // manifest 条目绕过状态与 stub 检查。这里取并集：计划项 ∪ 清单条目，
    // 让 `conftest.py` 等非计划产物也继续被覆盖。
    const statusByPath = new Map<string, unknown>();
    for (const entry of dictArray(manifest?.['artifacts'])) {
      const artifactPath = entry['path'];
      if (typeof artifactPath === 'string' && artifactPath.trim() !== '') {
        statusByPath.set(artifactPath, entry['status']);
      }
    }
    const plan = readJsonIfFile(
      join(runDir, ARTIFACTS_DIR, 'automation-plan-ir.json'),
    );
    const required = new Set<string>(statusByPath.keys());
    for (const item of dictArray(plan?.['items'])) {
      const artifactPath = item['code_artifact'];
      if (typeof artifactPath === 'string' && artifactPath.trim() !== '') {
        required.add(artifactPath);
      }
    }

    for (const artifactPath of required) {
      if (!statusByPath.has(artifactPath)) {
        blockers.push(`code_missing_from_manifest: ${artifactPath}`);
      } else {
        const status = statusByPath.get(artifactPath);
        if (status !== 'validated' && status !== 'verified') {
          blockers.push(
            `code_not_validated: ${artifactPath} status=${String(status ?? '<missing>')}`,
          );
        }
      }
      if (!artifactPath.endsWith('.py')) continue;
      // 缺文件/越界已由 E-G2 阻断，这里只负责识别仍残留的 scaffold stub。
      const absolute = resolve(codeRoot, artifactPath);
      if (!isWithin(codeRoot, absolute) || !isFile(absolute)) continue;
      let source: string;
      try {
        source = readFileSync(absolute, 'utf8');
      } catch {
        continue;
      }
      if (isStubSource(source)) blockers.push(`code_stub: ${artifactPath}`);
    }
  } else {
    // contract 是显式契约参考：允许 stub 与未验证状态，但不得冒充正式保障。
    warnings.push('contract_scope_code_status_exception');
  }

  /* 6. 覆盖义务（assurance 才要求 verified） ----------------------- */
  const coverage = readJsonIfFile(join(runDir, ARTIFACTS_DIR, COVERAGE));
  if (coverage === null) {
    blockers.push('missing_automation_coverage_ir');
  } else {
    // 完整性/锚定对两种 scope 都成立：content_hash、source_refs、summary
    // 与明细、义务集合与设计台账、执行/清单证据必须自洽；contract 只是
    // 不要求 verified=true。
    const evidenceContext = readCoverageEvidenceContext(runDir);
    if (evidenceContext.obligationLedgerInvalid) {
      blockers.push('coverage_obligation_ledger_invalid');
    }
    // assurance 下只要 coverage 声明了任何义务，就必须有设计台账可比对；
    // 唯一例外是工具侧标记的 synthetic（测试/局部运行）：run.json 与 coverage
    // 必须同时声明，防止普通用户仅改 run.json 自豁免。这里不能看 coverage
    // 自己报告的 HIGH/CRITICAL——攻击者正是先降级/删除再删台账。
    if (
      assuranceScope === 'assurance' &&
      dictArray(coverage['obligations']).length > 0 &&
      evidenceContext.obligationLedger === null &&
      !declaresSyntheticObligations(run, coverage)
    ) {
      blockers.push('coverage_obligation_ledger_missing');
    }
    const coverageIssues = validateAutomationCoverageReport(coverage, {
      manifest: readJsonIfFile(
        join(runDir, ARTIFACTS_DIR, 'code-manifest.json'),
      ),
      execution: readJsonIfFile(
        join(runDir, ARTIFACTS_DIR, 'execution-report-ir.json'),
      ),
      obligationLedger: evidenceContext.obligationLedger,
    });
    blockers.push(...coverageIssues.map((issue) => issue.code));

    if (assuranceScope === 'assurance') {
      // E-C-G5：只有与受影响用例关联的义务需要在本次增量中重新核实；
      // 未受影响义务的保障由已封存基线承担，不要求重跑。
      const affectedCases =
        gate === 'E-C-G5' && requiredCaseIds !== undefined
          ? new Set(requiredCaseIds)
          : null;
      // 受影响义务由设计台账 / test-case-ir 的权威绑定推导；coverage 自报的
      // case_ids 只作兜底，不能单独决定“未受影响”。
      const affectedObligationIds =
        affectedCases === null
          ? null
          : affectedObligationIdsFor(
              runDir,
              evidenceContext.obligationLedger,
              affectedCases,
            );
      for (const obligation of dictArray(coverage['obligations'])) {
        if (affectedCases !== null) {
          const obligationId = nonEmptyString(obligation['obligation_id']);
          const anchored =
            obligationId !== null &&
            affectedObligationIds !== null &&
            affectedObligationIds.has(obligationId);
          if (
            !anchored &&
            !obligationAffectsCases(obligation, affectedCases)
          ) {
            continue;
          }
        }
        const risk = riskLevelOf(obligation);
        if (!HIGH_RISK.has(risk) || obligation['verified'] === true) continue;
        if (hasLegalCoverageEvidence(obligation, evidenceContext)) continue;
        const obligationId = String(
          obligation['obligation_id'] ?? obligation['id'] ?? '<unknown>',
        );
        blockers.push(`coverage_unverified: ${obligationId}`);
      }
    }
  }

  /* 7. 自动化产物必须 approved ------------------------------------- */
  for (const [, name] of APPROVED_ARTIFACTS) {
    const artifact = readJsonIfFile(join(runDir, ARTIFACTS_DIR, name));
    if (artifact === null || artifact['status'] !== 'approved') {
      blockers.push(`artifact_not_approved: ${name}`);
    }
  }

  /* 8. 未决决策 ---------------------------------------------------- */
  const decisions = listDecisions(runDir, { status: 'open' });
  if (decisions.items.length > 0) blockers.push('open_decision');

  /* 9. contract scope 明确不声明正式保障 -------------------------- */
  if (assuranceOpen) {
    warnings.push('contract_scope_does_not_assert_assurance');
  }

  const finalBlockers = dedupe(blockers);
  return {
    gate,
    status: finalBlockers.length === 0 ? 'pass' : 'fail',
    blockers: finalBlockers,
    warnings: dedupe(warnings),
    checked_at: utcNow(),
    assurance_scope: assuranceScope,
    assurance_open: assuranceOpen,
  };
}
