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
import { validateAutomationCoverageReport } from './automation_coverage.js';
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
 * 可替代 `verified` 的合法豁免/人工证据。
 *
 * `covered` / `point_covered` 等 disposition 只是台账结论，不能反过来充当
 * “未验证义务已经处置”的证据；必须存在显式 waiver 引用/对象，或带责任人
 * 与时间的人工执行证据。
 */
const WAIVER_REF_KEYS = [
  'waiver',
  'waiver_id',
  'waiver_ref',
  'waiver_evidence',
];
const MANUAL_EVIDENCE_KEYS = [
  'manual_evidence',
  'manual_execution',
  'human_evidence',
];
const OWNER_KEYS = [
  'responsible_person',
  'residual_risk_owner',
  'manual_owner',
  'owner',
  'executed_by',
  'executor',
  'approved_by',
];
const TIME_KEYS = [
  'executed_at',
  'manual_executed_at',
  'recorded_at',
  'approved_at',
  'timestamp',
  'at',
];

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

function nonEmpty(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return value !== null && value !== undefined;
}

function firstNonEmptyString(record: Dict, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

function firstTimestamp(record: Dict, keys: string[]): Date | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'string' || value.trim() === '') continue;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  return null;
}

function approverNames(value: unknown): string[] {
  if (typeof value === 'string') {
    return value.trim() === '' ? [] : [value.trim()];
  }
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string => typeof item === 'string' && item.trim() !== '',
  );
}

function riskLevelOf(obligation: Dict): string {
  return String(
    obligation['risk_level'] ?? obligation['risk'] ?? '',
  ).toUpperCase();
}

/** 合法 waiver 对象：责任人/时间/补偿性验证齐备，CRITICAL 需两名批准人。 */
function isLegalWaiverObject(waiver: Dict, risk: string): boolean {
  if (!nonEmpty(waiver['waiver_id'] ?? waiver['id'])) return false;
  const approvers = approverNames(waiver['approved_by']);
  if (approvers.length === 0) return false;
  if (risk === 'CRITICAL' && new Set(approvers).size < 2) return false;
  if (firstTimestamp(waiver, ['approved_at']) === null) return false;
  if (!nonEmpty(waiver['compensating_verification'])) return false;
  const expiresAt = firstTimestamp(waiver, ['expires_at']);
  if (expiresAt !== null && expiresAt.getTime() <= Date.now()) return false;
  return true;
}

function hasLegalCoverageEvidence(obligation: Dict): boolean {
  const risk = riskLevelOf(obligation);

  for (const key of WAIVER_REF_KEYS) {
    const value = obligation[key];
    if (isDict(value)) {
      if (isLegalWaiverObject(value, risk)) return true;
    } else if (typeof value === 'string' && value.trim() !== '') {
      // 已登记 waiver 的引用；签名校验属于 waiver 工具平面。
      return true;
    }
  }

  for (const key of MANUAL_EVIDENCE_KEYS) {
    const value = obligation[key];
    if (isDict(value)) {
      const owner = firstNonEmptyString(value, OWNER_KEYS);
      const at = firstTimestamp(value, TIME_KEYS);
      const detail =
        nonEmpty(value['evidence']) ||
        nonEmpty(value['description']) ||
        nonEmpty(value['evidence_ref']) ||
        nonEmpty(value['result']);
      if (owner !== null && at !== null && detail) return true;
    } else if (typeof value === 'string' && value.trim() !== '') {
      // 字符串引用必须由义务本身补足责任人与时间。
      const owner = firstNonEmptyString(obligation, OWNER_KEYS);
      const at = firstTimestamp(obligation, TIME_KEYS);
      if (owner !== null && at !== null) return true;
    }
  }

  return false;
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
    // 与明细、执行/清单证据必须自洽；contract 只是不要求 verified=true。
    const coverageIssues = validateAutomationCoverageReport(coverage, {
      manifest: readJsonIfFile(
        join(runDir, ARTIFACTS_DIR, 'code-manifest.json'),
      ),
      execution: readJsonIfFile(
        join(runDir, ARTIFACTS_DIR, 'execution-report-ir.json'),
      ),
    });
    blockers.push(...coverageIssues.map((issue) => issue.code));

    if (assuranceScope === 'assurance') {
      // E-C-G5：只有与受影响用例关联的义务需要在本次增量中重新核实；
      // 未受影响义务的保障由已封存基线承担，不要求重跑。
      const affectedCases =
        gate === 'E-C-G5' && requiredCaseIds !== undefined
          ? new Set(requiredCaseIds)
          : null;
      for (const obligation of dictArray(coverage['obligations'])) {
        if (
          affectedCases !== null &&
          !obligationAffectsCases(obligation, affectedCases)
        ) {
          continue;
        }
        const risk = riskLevelOf(obligation);
        if (!HIGH_RISK.has(risk) || obligation['verified'] === true) continue;
        if (hasLegalCoverageEvidence(obligation)) continue;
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
