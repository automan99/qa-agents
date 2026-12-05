/**
 * E-G5 / E-C-G5 自动化发布门禁。
 *
 * 发布前必须证明：评审门禁通过且评审报告绑定了当前输入哈希、执行证据符合
 * `assurance_scope`、代码静态校验通过、覆盖义务已核实、自动化产物已批准、
 * 没有未决决策。门禁只读取 run 目录与既有工具平面，不执行 Python。
 */
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { isDict, loadJson, utcNow } from './common.js';
import {
  automationGateFor,
  readAutomationProfile,
} from './automation_profile.js';
import type { AutomationProfile } from './automation_profile.js';
import { automationReviewInputHash } from './automation_review.js';
import { checkAutomationCodeGate } from './code_validate.js';
import { listDecisions } from './decisions.js';
import { checkExecutionGate } from './execution_record.js';

type Dict = Record<string, unknown>;

export interface AutomationPublishGateOptions {
  runDir: string;
  gate?: 'E-G5' | 'E-C-G5';
  /** 增量封存/发布所需基线；E-C-G5 后续切片使用。 */
  baselineDir?: string;
  /** E-C-G5：只要求这些受影响用例有执行结果。 */
  requiredCaseIds?: string[];
  /** 覆盖 run.json 的 assurance_scope；缺省读 run.json，再缺省 assurance。 */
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

/** 可替代 `verified` 的处置/人工证据；`pending` / `unresolved` 不算完成。 */
const WAIVER_KEYS = [
  'waiver',
  'waiver_id',
  'waiver_ref',
  'waiver_evidence',
  'manual_evidence',
  'manual_execution',
  'human_evidence',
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

function hasDispositionEvidence(obligation: Dict): boolean {
  const disposition = obligation['disposition'];
  if (typeof disposition === 'string') {
    const value = disposition.trim().toLowerCase();
    if (value !== '' && !['pending', 'unresolved'].includes(value)) return true;
  } else if (nonEmpty(disposition)) {
    return true;
  }
  for (const key of WAIVER_KEYS) {
    if (nonEmpty(obligation[key])) return true;
  }
  for (const row of dictArray(obligation['evidence'])) {
    const kind = String(row['kind'] ?? '').toLowerCase();
    if (kind === 'manual' || kind === 'human') return true;
  }
  return false;
}

/** 门禁通过：run.json 已登记 pass，或 `gates/<gate>.json` 的 status 为 pass。 */
function gatePassed(runDir: string, run: Dict, gate: string): boolean {
  const gates = run['gates'];
  if (isDict(gates) && gates[gate] === 'pass') return true;
  const file = readJsonIfFile(join(runDir, 'gates', `${gate}.json`));
  return file !== null && file['status'] === 'pass';
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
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

  const assuranceScope: 'contract' | 'assurance' =
    options.assuranceScope ??
    (run !== null && run['assurance_scope'] === 'contract'
      ? 'contract'
      : 'assurance');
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
  const execution = checkExecutionGate(runDir, {
    allowMock: assuranceOpen,
    ...(options.requiredCaseIds !== undefined
      ? { requiredCaseIds: options.requiredCaseIds }
      : {}),
  });
  blockers.push(...execution.blockers);
  warnings.push(...execution.warnings);

  /* 5. 代码静态校验 ------------------------------------------------ */
  const code = checkAutomationCodeGate(runDir);
  blockers.push(...code.blockers);
  warnings.push(...code.warnings);

  /* 6. 覆盖义务（assurance 才要求 verified） ----------------------- */
  const coverage = readJsonIfFile(join(runDir, ARTIFACTS_DIR, COVERAGE));
  if (coverage === null) {
    blockers.push('missing_automation_coverage_ir');
  } else if (assuranceScope === 'assurance') {
    for (const obligation of dictArray(coverage['obligations'])) {
      const risk = String(
        obligation['risk_level'] ?? obligation['risk'] ?? '',
      ).toUpperCase();
      if (!HIGH_RISK.has(risk) || obligation['verified'] === true) continue;
      if (hasDispositionEvidence(obligation)) continue;
      const obligationId = String(
        obligation['obligation_id'] ?? obligation['id'] ?? '<unknown>',
      );
      blockers.push(`coverage_unverified: ${obligationId}`);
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
