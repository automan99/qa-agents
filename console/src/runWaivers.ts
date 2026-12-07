import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { ConsoleConfig } from './config.js';
import { cliDisplayCommand } from './toolPlane.js';
import { WaiverApprovalStore } from './waiverApprovals.js';
import { WaiverLinkStore } from './waiverLinks.js';

export interface WaiverCompensatingVerification {
  type: string;
  description: string;
  schedule: string | null;
  evidence_ref: string | null;
}

export interface WaiverRemediationPlan {
  description: string;
  target_date: string;
}

export interface WaiverRequestView {
  waiver_id: string;
  obligation_id: string;
  risk_level: string;
  reason_code: string;
  rationale: string;
  residual_risk: string;
  residual_risk_owner: string;
  compensating_verification: WaiverCompensatingVerification[];
  remediation_plan: WaiverRemediationPlan | null;
  approved_by: string[];
  expires_at: string;
  signed: boolean;
  raw: Record<string, unknown>;
}

export interface WaiverCounts {
  total: number;
  signed: number;
  pending: number;
  byRisk: Record<string, number>;
}

export interface WaiverLedgerView {
  total: number;
  covered: number;
  notApplicableProposed: number;
  notApplicable: number;
  waived: number;
  uncovered: number;
  pending: number;
  stale: number;
}

export interface WaiverReviewOnlyItem {
  obligationId: string;
  riskLevel: string;
  coverageItem: string;
  question: string;
  rationale: string;
}

export interface WaiverCheck {
  id: string;
  tone: 'warning' | 'danger';
  message: string;
  waiverIds: string[];
}

export interface WaiverSignedSummary {
  exists: boolean;
  total: number;
  waiverIds: string[];
  signedAt: string | null;
}

export interface WaiverCommandView {
  cwd: string;
  runDir: string;
  cli: string;
  lines: string[];
  notes: string[];
  instructionsPath: string | null;
}

export interface WaiverApprovalView {
  status: 'none' | 'partial' | 'signed' | 'error';
  approvals: Array<{ id: string; name: string; at: string }>;
  requiredApprovers: number;
  activeLinkCount: number;
  lastError: string | null;
}

export interface WaiverView {
  exists: boolean;
  requests: WaiverRequestView[];
  counts: WaiverCounts;
  ledger: WaiverLedgerView | null;
  reviewOnly: WaiverReviewOnlyItem[];
  checks: WaiverCheck[];
  signed: WaiverSignedSummary;
  command: WaiverCommandView;
  linkEnabled: boolean;
  approval: Record<string, WaiverApprovalView>;
  warnings: string[];
}

interface JsonRead {
  exists: boolean;
  data: unknown | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseTimestamp(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  let text = value.trim();
  if (text.endsWith('Z')) {
    text = text.slice(0, -1) + 'Z';
  }
  const hasTimezone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  if (!hasTimezone) {
    text += 'Z';
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

async function readJson(
  path: string,
  warnings: string[],
  label: string,
): Promise<JsonRead> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      warnings.push(`${label}: ${errorMessage(error)}`);
    }
    return { exists: false, data: null };
  }
  try {
    return { exists: true, data: JSON.parse(text) as unknown };
  } catch (error) {
    warnings.push(`${label}: ${errorMessage(error)}`);
    return { exists: true, data: null };
  }
}

function extractRequests(data: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(data)) {
    return data.filter(isRecord);
  }
  if (!isRecord(data)) {
    return [];
  }
  for (const key of ['requests', 'waivers']) {
    const value = data[key];
    if (Array.isArray(value)) {
      return value.filter(isRecord);
    }
  }
  if (isRecord(data.waiver)) {
    return [data.waiver];
  }
  if (asString(data.obligation_id)) {
    return [data];
  }
  return [];
}

export const extractWaiverRequests = extractRequests;

function mapRequest(
  raw: Record<string, unknown>,
  signedIds: Set<string>,
  signedApprovers: Map<string, string[]>,
): WaiverRequestView {
  const waiverId = asString(raw.waiver_id);
  const entries = Array.isArray(raw.compensating_verification)
    ? raw.compensating_verification.filter(isRecord)
    : [];
  const remediation = isRecord(raw.remediation_plan)
    ? raw.remediation_plan
    : null;
  const signed = waiverId !== '' && signedIds.has(waiverId);
  const approvedBy =
    signed && signedApprovers.has(waiverId)
      ? (signedApprovers.get(waiverId) as string[])
      : asStringArray(raw.approved_by);
  return {
    waiver_id: waiverId,
    obligation_id: asString(raw.obligation_id),
    risk_level: asString(raw.risk_level).toUpperCase(),
    reason_code: asString(raw.reason_code),
    rationale: asString(raw.rationale),
    residual_risk: asString(raw.residual_risk),
    residual_risk_owner: asString(raw.residual_risk_owner),
    compensating_verification: entries.map((entry) => ({
      type: asString(entry.type),
      description: asString(entry.description),
      schedule: typeof entry.schedule === 'string' ? entry.schedule : null,
      evidence_ref:
        typeof entry.evidence_ref === 'string' ? entry.evidence_ref : null,
    })),
    remediation_plan: remediation
      ? {
          description: asString(remediation.description),
          target_date: asString(remediation.target_date),
        }
      : null,
    approved_by: approvedBy,
    expires_at: asString(raw.expires_at),
    signed,
    raw,
  };
}

function signedApproverMap(
  file: JsonRead,
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!file.exists || !isRecord(file.data)) {
    return result;
  }
  const waivers = Array.isArray(file.data.waivers)
    ? file.data.waivers.filter(isRecord)
    : [];
  for (const waiver of waivers) {
    const waiverId = asString(waiver.waiver_id);
    const approvedBy = asStringArray(waiver.approved_by);
    if (waiverId !== '' && approvedBy.length > 0) {
      result.set(waiverId, approvedBy);
    }
  }
  return result;
}

function signedView(file: JsonRead): WaiverSignedSummary {
  if (!file.exists || !isRecord(file.data)) {
    return {
      exists: file.exists,
      total: 0,
      waiverIds: [],
      signedAt: null,
    };
  }
  const waivers = Array.isArray(file.data.waivers)
    ? file.data.waivers.filter(isRecord)
    : [];
  const waiverIds = waivers
    .map((waiver) => asString(waiver.waiver_id))
    .filter((id) => id !== '');
  return {
    exists: true,
    total: waiverIds.length,
    waiverIds,
    signedAt: asString(file.data.created_at) || null,
  };
}

function ledgerView(data: Record<string, unknown>): WaiverLedgerView {
  const summary = isRecord(data.summary) ? data.summary : {};
  const obligations = Array.isArray(data.obligations)
    ? data.obligations.filter(isRecord)
    : [];
  const counts: WaiverLedgerView = {
    total: obligations.length,
    covered: 0,
    notApplicableProposed: 0,
    notApplicable: 0,
    waived: 0,
    uncovered: 0,
    pending: 0,
    stale: 0,
  };
  for (const obligation of obligations) {
    switch (asString(obligation.status)) {
      case 'covered':
      case 'point_covered':
        counts.covered += 1;
        break;
      case 'not_applicable_proposed':
        counts.notApplicableProposed += 1;
        break;
      case 'not_applicable':
        counts.notApplicable += 1;
        break;
      case 'waived':
        counts.waived += 1;
        break;
      case 'uncovered':
        counts.uncovered += 1;
        break;
      case 'pending':
        counts.pending += 1;
        break;
      case 'stale':
        counts.stale += 1;
        break;
      default:
        break;
    }
  }
  const overrides: Array<[keyof WaiverLedgerView, string]> = [
    ['total', 'total'],
    ['covered', 'covered'],
    ['notApplicableProposed', 'not_applicable_proposed'],
    ['notApplicable', 'not_applicable'],
    ['waived', 'waived'],
    ['uncovered', 'uncovered'],
    ['pending', 'pending'],
    ['stale', 'stale'],
  ];
  for (const [target, source] of overrides) {
    const value = summary[source];
    if (typeof value === 'number') {
      counts[target] = value;
    }
  }
  return counts;
}

function reviewOnlyItems(
  data: Record<string, unknown>,
  requestObligations: Set<string>,
): WaiverReviewOnlyItem[] {
  const obligations = Array.isArray(data.obligations)
    ? data.obligations.filter(isRecord)
    : [];
  const items: WaiverReviewOnlyItem[] = [];
  for (const obligation of obligations) {
    if (asString(obligation.status) !== 'not_applicable_proposed') {
      continue;
    }
    const obligationId = asString(obligation.obligation_id);
    if (obligationId !== '' && requestObligations.has(obligationId)) {
      continue;
    }
    const disposition = isRecord(obligation.disposition)
      ? obligation.disposition
      : {};
    items.push({
      obligationId,
      riskLevel: asString(obligation.risk_level).toUpperCase(),
      coverageItem: asString(obligation.coverage_item),
      question: asString(obligation.question),
      rationale: asString(disposition.rationale),
    });
  }
  return items;
}

function duplicateIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (id === '') {
      continue;
    }
    if (seen.has(id)) {
      duplicates.add(id);
    } else {
      seen.add(id);
    }
  }
  return [...duplicates].sort();
}

function preflightChecks(
  requests: WaiverRequestView[],
  ledger: Record<string, unknown> | null,
): WaiverCheck[] {
  const checks: WaiverCheck[] = [];
  const add = (
    id: string,
    tone: WaiverCheck['tone'],
    message: string,
    waiverIds: string[],
  ) => {
    if (waiverIds.length > 0) {
      checks.push({ id, tone, message, waiverIds });
    }
  };
  const now = Date.now();

  add(
    'expired',
    'danger',
    '存在已过期的豁免，签署前需要刷新 expires_at',
    requests
      .filter((request) => {
        const expires = parseTimestamp(request.expires_at);
        return expires !== null && expires.getTime() <= now;
      })
      .map((request) => request.waiver_id),
  );

  add(
    'missing_approvers',
    'danger',
    '存在没有批准人的豁免',
    requests
      .filter((request) => request.approved_by.length === 0)
      .map((request) => request.waiver_id),
  );

  add(
    'critical_approvers',
    'danger',
    'CRITICAL 豁免需要至少两名不同的批准人',
    requests
      .filter(
        (request) =>
          request.risk_level === 'CRITICAL' &&
          request.approved_by.length > 0 &&
          new Set(request.approved_by).size < 2,
      )
      .map((request) => request.waiver_id),
  );

  add(
    'owner_approver',
    'danger',
    '批准人不能同时是 residual_risk_owner',
    requests
      .filter(
        (request) =>
          request.residual_risk_owner !== '' &&
          request.approved_by.includes(request.residual_risk_owner),
      )
      .map((request) => request.waiver_id),
  );

  const duplicatedWaivers = duplicateIds(
    requests.map((request) => request.waiver_id),
  );
  add(
    'duplicate_waiver_id',
    'danger',
    `重复的 waiver_id：${duplicatedWaivers.join('、')}`,
    duplicatedWaivers,
  );

  const duplicatedObligations = duplicateIds(
    requests.map((request) => request.obligation_id),
  );
  add(
    'duplicate_obligation_id',
    'warning',
    `同一义务存在多条豁免请求：${duplicatedObligations.join('、')}`,
    duplicatedObligations,
  );

  if (ledger !== null) {
    const ledgerIds = new Set(
      (Array.isArray(ledger.obligations) ? ledger.obligations : [])
        .filter(isRecord)
        .map((obligation) => asString(obligation.obligation_id))
        .filter((id) => id !== ''),
    );
    if (ledgerIds.size > 0) {
      add(
        'unknown_obligation',
        'danger',
        '请求的 obligation_id 不在当前覆盖义务台账中',
        requests
          .filter(
            (request) =>
              request.obligation_id !== '' &&
              !ledgerIds.has(request.obligation_id),
          )
          .map((request) => request.waiver_id),
      );
    }
  }

  return checks;
}

function countsView(requests: WaiverRequestView[]): WaiverCounts {
  const byRisk: Record<string, number> = {};
  let signed = 0;
  for (const request of requests) {
    const key = request.risk_level || 'UNKNOWN';
    byRisk[key] = (byRisk[key] ?? 0) + 1;
    if (request.signed) {
      signed += 1;
    }
  }
  return {
    total: requests.length,
    signed,
    pending: requests.length - signed,
    byRisk,
  };
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function commandView(
  config: ConsoleConfig,
  runDir: string,
): WaiverCommandView {
  const relativeRunDir = relative(config.productRoot, runDir) || '.';
  const cli = cliDisplayCommand(config);
  const instructions = join(runDir, 'waiver-instructions.md');
  return {
    cwd: config.productRoot,
    runDir: relativeRunDir,
    cli,
    lines: [
      `cd ${shellQuote(config.productRoot)}`,
      `RUN=${shellQuote(relativeRunDir)}`,
      'export ATD_LEDGER_KEY="<在独立终端输入或生成>"',
      `${cli} approve-waiver --run-dir "$RUN" --input "$RUN/waiver-requests.json" --json`,
      `${cli} check-gate --gate G4 --run-dir "$RUN"`,
    ],
    notes: [
      config.authMode === 'token'
        ? '也可在豁免清单中直接录入工号与姓名，由控制台进程使用启动环境中的 ATD_LEDGER_KEY 完成签名；控制台不通过 API 回显密钥。'
        : '密钥只在控制台服务进程环境；不返回给前端、不写日志。',
      '签署后先重跑 A8 独立评审，再执行 G4。',
    ],
    instructionsPath: existsSync(instructions) ? instructions : null,
  };
}

export async function waiverView(
  config: ConsoleConfig,
  runDir: string,
): Promise<WaiverView> {
  const warnings: string[] = [];
  const requestsFile = await readJson(
    join(runDir, 'waiver-requests.json'),
    warnings,
    'waiver-requests.json',
  );
  const ledgerFile = await readJson(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    warnings,
    'coverage-obligation-ir.json',
  );
  const signedFile = await readJson(
    join(runDir, 'artifacts', 'coverage-waiver.json'),
    warnings,
    'coverage-waiver.json',
  );

  const signed = signedView(signedFile);
  const signedIds = new Set(signed.waiverIds);
  const signedApprovers = signedApproverMap(signedFile);
  const requests = extractRequests(requestsFile.data).map((raw) =>
    mapRequest(raw, signedIds, signedApprovers),
  );
  const ledgerData = isRecord(ledgerFile.data) ? ledgerFile.data : null;
  const requestObligations = new Set(
    requests
      .map((request) => request.obligation_id)
      .filter((id) => id !== ''),
  );

  const linkStore = new WaiverLinkStore(config.stateDir);
  const approvalStore = new WaiverApprovalStore(config.stateDir);
  const approval: Record<string, WaiverApprovalView> = {};
  for (const request of requests) {
    const waiverId = request.waiver_id || request.obligation_id;
    if (!waiverId) {
      continue;
    }
    const requiredApprovers =
      request.risk_level === 'CRITICAL' ? 2 : 1;
    const record = await approvalStore.get(
      runDir,
      waiverId,
      requiredApprovers,
    );
    const links = await linkStore.listForWaiver(runDir, waiverId);
    approval[waiverId] = {
      status: record.status,
      approvals: record.approvals.map((item) => ({
        id: item.tp_user_id,
        name: item.tp_user_name,
        at: item.at,
      })),
      requiredApprovers,
      activeLinkCount: links.filter((link) => link.status === 'active')
        .length,
      lastError: record.last_error,
    };
  }

  return {
    exists: requestsFile.exists || signedFile.exists,
    requests,
    counts: countsView(requests),
    ledger: ledgerData ? ledgerView(ledgerData) : null,
    reviewOnly: ledgerData
      ? reviewOnlyItems(ledgerData, requestObligations)
      : [],
    checks: preflightChecks(requests, ledgerData),
    signed,
    command: commandView(config, runDir),
    linkEnabled: config.authMode === 'oauth',
    approval,
    warnings,
  };
}
