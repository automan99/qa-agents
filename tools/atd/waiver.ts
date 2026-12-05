/** 人工签核的覆盖豁免：字段校验、职责分离、有效期与 HMAC 签名。 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import {
  canonicalJson,
  deepCopyPreservingNumbers,
  isDict,
  pyRepr,
  sha256Text,
  utcNow,
  ValueError,
} from './common.js';

type Obj = Record<string, any>;

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const REASON_CODES = new Set([
  'environment_unavailable',
  'tooling_gap',
  'cost_benefit',
  'legacy_constraint',
  'external_dependency',
  'other',
]);
export const COMPENSATING_VERIFICATION_TYPES = new Set([
  'contract_test',
  'monitoring_alert',
  'manual_verification',
  'staged_rollout',
  'rollback_plan',
]);
export const EXPIRY_DAYS: Record<string, number> = {
  CRITICAL: 14,
  HIGH: 30,
  MEDIUM: 90,
  LOW: 90,
};
export const REQUEST_FIELDS = [
  'waiver_id',
  'obligation_id',
  'risk_level',
  'reason_code',
  'rationale',
  'residual_risk',
  'residual_risk_owner',
  'compensating_verification',
  'remediation_plan',
  'approved_by',
  'approved_at',
  'expires_at',
];
export const SIGNATURE_PATTERN = /^hmac-sha256:[0-9a-f]{64}$/;
export const MISSING_KEY_MESSAGE = '未提供密钥，无法校验豁免签名';
const _DESIGNER_FIELDS = [
  'designed_by',
  'designer',
  'designers',
  'author',
  'authors',
  'created_by',
];

function _jsonCopy<T>(value: T): T {
  return deepCopyPreservingNumbers(value);
}

function _parseTimestamp(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let text = value.trim();
  if (text.endsWith('Z')) text = text.slice(0, -1) + 'Z';
  const hasTimezone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  if (!hasTimezone) text += 'Z';
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed);
}

function _referenceNow(now?: string | null): Date {
  const parsed = _parseTimestamp(now);
  if (parsed !== null) return parsed;
  return _parseTimestamp(utcNow()) ?? new Date();
}

function _nonEmptyStr(value: unknown): boolean {
  return typeof value === 'string' && Boolean(value.trim());
}

function _truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

function _approvers(waiver: Obj): string[] {
  const approvedBy = waiver['approved_by'];
  if (!Array.isArray(approvedBy)) return [];
  return approvedBy.filter(
    (item): item is string => typeof item === 'string' && Boolean(item.trim()),
  );
}

function _designers(waiver: Obj): Set<string> {
  const found = new Set<string>();
  for (const field of _DESIGNER_FIELDS) {
    const value = waiver[field];
    if (typeof value === 'string' && value.trim()) {
      found.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim()) found.add(item);
      }
    }
  }
  return found;
}

function _obligationById(ledger: unknown, obligationId: string): Obj | null {
  if (!isDict(ledger)) return null;
  const obligations = ledger['obligations'];
  if (!Array.isArray(obligations)) return null;
  for (const obligation of obligations) {
    if (!isDict(obligation)) continue;
    const raw = obligation['obligation_id'];
    const text = typeof raw === 'string' ? raw : String(raw);
    if (text === obligationId) return obligation;
  }
  return null;
}

/** 对台账义务的 (obligation_id, risk_level) 计算稳定摘要。 */
export function waiver_digest(ledger: Obj): string {
  const obligations = isDict(ledger) ? ledger['obligations'] : null;
  const entries: string[][] = [];
  for (const obligation of Array.isArray(obligations) ? obligations : []) {
    if (!isDict(obligation)) continue;
    entries.push([
      String(_truthy(obligation['obligation_id']) ? obligation['obligation_id'] : ''),
      String(_truthy(obligation['risk_level']) ? obligation['risk_level'] : '').toUpperCase(),
    ]);
  }
  entries.sort((left, right) => {
    if (left[0] < right[0]) return -1;
    if (left[0] > right[0]) return 1;
    if (left[1] < right[1]) return -1;
    if (left[1] > right[1]) return 1;
    return 0;
  });
  const payload = canonicalJson(entries);
  return sha256Text(payload);
}

/** 从运行产物读取原始豁免记录（尚未验签）。 */
export function collect_waivers(artifacts: unknown): Obj[] {
  const rows: Obj[] = [];
  if (!isDict(artifacts)) return rows;
  for (const key of ['coverage_waiver', 'coverage_waiver_ir', 'waiver', 'waivers']) {
    const value = artifacts[key];
    if (isDict(value)) {
      const nested = value['waivers'];
      if (Array.isArray(nested)) {
        rows.push(...nested.filter(isDict));
      } else if (_truthy(value['obligation_id'])) {
        rows.push(value);
      }
    } else if (Array.isArray(value)) {
      rows.push(...value.filter(isDict));
    }
  }
  return rows;
}

function _structureErrors(waiver: unknown): string[] {
  const errors: string[] = [];
  if (!isDict(waiver)) return ['豁免必须是对象'];
  for (const field of REQUEST_FIELDS) {
    if (
      field === 'compensating_verification' ||
      field === 'remediation_plan' ||
      field === 'approved_by'
    ) {
      continue;
    }
    if (!_nonEmptyStr(waiver[field])) {
      errors.push(`缺少 ${field}`);
    }
  }
  const riskLevel = String(
    _truthy(waiver['risk_level']) ? waiver['risk_level'] : '',
  ).toUpperCase();
  if (!RISK_LEVELS.includes(riskLevel as (typeof RISK_LEVELS)[number])) {
    errors.push(`risk_level 非法：${pyRepr(waiver['risk_level'])}`);
  }
  const reasonCode = String(
    _truthy(waiver['reason_code']) ? waiver['reason_code'] : '',
  );
  if (!REASON_CODES.has(reasonCode)) {
    errors.push(`reason_code 非法：${pyRepr(waiver['reason_code'])}`);
  }

  const approvers = _approvers(waiver);
  if (approvers.length === 0) {
    errors.push('approved_by 必须是非空批准人列表');
  }
  if (riskLevel === 'CRITICAL') {
    if (approvers.length < 2) {
      errors.push('CRITICAL 豁免至少需要两名批准人');
    } else if (new Set(approvers).size !== approvers.length) {
      errors.push('CRITICAL 豁免批准人必须互不相同');
    }
  }

  const entries = waiver['compensating_verification'];
  if (!Array.isArray(entries) || entries.length === 0) {
    errors.push('compensating_verification 至少需要一条');
  } else {
    for (const entry of entries) {
      if (!isDict(entry)) {
        errors.push('compensating_verification 项必须是对象');
        continue;
      }
      if (!COMPENSATING_VERIFICATION_TYPES.has(String(entry['type']))) {
        errors.push(`补偿性验证类型非法：${pyRepr(entry['type'])}`);
      }
      if (!_nonEmptyStr(entry['description'])) {
        errors.push('补偿性验证缺少 description');
      }
      if (!_nonEmptyStr(entry['evidence_ref']) && !_nonEmptyStr(entry['schedule'])) {
        errors.push('补偿性验证缺少 evidence_ref 或 schedule');
      }
    }
  }

  const remediation = waiver['remediation_plan'];
  if (!isDict(remediation)) {
    errors.push('缺少 remediation_plan');
  } else if (
    !_nonEmptyStr(remediation['description']) ||
    !_nonEmptyStr(remediation['target_date'])
  ) {
    errors.push('remediation_plan 必须包含 description 与 target_date');
  }

  const approvedAt = _parseTimestamp(waiver['approved_at']);
  const expiresAt = _parseTimestamp(waiver['expires_at']);
  if (approvedAt === null) errors.push('approved_at 不是合法时间');
  if (expiresAt === null) errors.push('expires_at 不是合法时间');
  if (approvedAt !== null && expiresAt !== null) {
    if (expiresAt.getTime() <= approvedAt.getTime()) {
      errors.push('expires_at 必须晚于 approved_at');
    }
    const capDays = EXPIRY_DAYS[riskLevel];
    if (
      capDays !== undefined &&
      expiresAt.getTime() - approvedAt.getTime() > capDays * 86_400_000
    ) {
      errors.push(`${riskLevel} 豁免有效期不得超过 ${capDays} 天`);
    }
  }

  const owner = String(
    _truthy(waiver['residual_risk_owner']) ? waiver['residual_risk_owner'] : '',
  ).trim();
  if (owner && new Set(approvers).has(owner)) {
    errors.push('批准人不能同时是 residual_risk_owner');
  }
  const designers = _designers(waiver);
  const conflict = [...new Set(approvers)].filter((item) => designers.has(item)).sort();
  if (conflict.length > 0) {
    errors.push(`批准人不能同时是设计者：${pyRepr(conflict)}`);
  }
  return errors;
}

function _ledgerErrors(waiver: Obj, ledger: unknown): string[] {
  const errors: string[] = [];
  const obligationId = String(
    _truthy(waiver['obligation_id']) ? waiver['obligation_id'] : '',
  );
  const obligation = _obligationById(ledger, obligationId);
  if (obligation === null) {
    errors.push(`义务 ${pyRepr(obligationId)} 不在当前台账中`);
  } else {
    const expectedRisk = String(
      _truthy(obligation['risk_level']) ? obligation['risk_level'] : '',
    ).toUpperCase();
    const actualRisk = String(
      _truthy(waiver['risk_level']) ? waiver['risk_level'] : '',
    ).toUpperCase();
    if (expectedRisk && expectedRisk !== actualRisk) {
      errors.push(
        `risk_level ${pyRepr(actualRisk)} 与台账义务风险层 ${pyRepr(expectedRisk)} 不一致`,
      );
    }
  }
  const digest = waiver['ledger_digest'];
  if (!_nonEmptyStr(digest)) {
    errors.push('缺少 ledger_digest');
  } else if (digest !== waiver_digest(isDict(ledger) ? ledger : {})) {
    errors.push('ledger_digest 与当前台账不一致');
  }
  return errors;
}

function _signaturePayload(waiver: Obj): string {
  const core: Obj = {};
  for (const [key, value] of Object.entries(waiver)) {
    if (key !== 'signature') core[key] = value;
  }
  const payload = {
    waiver: core,
    obligation_id: waiver['obligation_id'] ?? null,
    ledger_digest: waiver['ledger_digest'] ?? null,
    approved_at: waiver['approved_at'] ?? null,
    expires_at: waiver['expires_at'] ?? null,
    approved_by: waiver['approved_by'] ?? null,
  };
  return canonicalJson(payload, {
    default: (value) => String(value),
  });
}

function _sign(waiver: Obj, key: string): string {
  const digest = createHmac('sha256', key)
    .update(_signaturePayload(waiver), 'utf8')
    .digest('hex');
  return `hmac-sha256:${digest}`;
}

/** 校验并签署一条人工豁免；任何治理违规都以 ValueError 失败关闭。 */
export function create_waiver(
  request: Obj,
  ledger: Obj,
  options: { key: string; now?: string | null },
): Obj {
  const { key, now } = options;
  if (!isDict(request)) {
    throw new ValueError('豁免请求必须是对象');
  }
  if (!_nonEmptyStr(key)) {
    throw new ValueError('签名密钥不能为空');
  }

  const waiver = _jsonCopy(request);
  if (!_nonEmptyStr(waiver['approved_at']) && _nonEmptyStr(now)) {
    waiver['approved_at'] = now;
  }
  waiver['risk_level'] = String(
    _truthy(waiver['risk_level']) ? waiver['risk_level'] : '',
  ).toUpperCase();
  waiver['ledger_digest'] = waiver_digest(ledger);
  delete waiver['signature'];

  const errors = _structureErrors(waiver);
  errors.push(..._ledgerErrors(waiver, ledger));
  const reference = _referenceNow(now);
  const expiresAt = _parseTimestamp(waiver['expires_at']);
  if (expiresAt !== null && expiresAt.getTime() <= reference.getTime()) {
    errors.push('expires_at 已过期');
  }
  if (errors.length > 0) {
    throw new ValueError(errors.join('；'));
  }

  waiver['signature'] = _sign(waiver, key);
  return waiver;
}

/** 校验豁免结构、批准、职责分离、有效期、摘要与签名。 */
export function verify_waiver(
  waiver: Obj,
  ledger: Obj,
  options: { key?: string | null; now?: string | null } = {},
): string[] {
  const { key, now } = options;
  if (!isDict(waiver)) {
    return ['豁免必须是对象'];
  }
  const errors = _structureErrors(waiver);
  errors.push(..._ledgerErrors(waiver, ledger));

  const reference = _referenceNow(now);
  const expiresAt = _parseTimestamp(waiver['expires_at']);
  if (expiresAt !== null && expiresAt.getTime() <= reference.getTime()) {
    errors.push('豁免已过期');
  }

  const signature = waiver['signature'];
  if (!_nonEmptyStr(signature)) {
    errors.push('缺少 signature');
  } else if (!SIGNATURE_PATTERN.test(String(signature))) {
    errors.push('signature 格式无效');
  } else if (!_nonEmptyStr(key)) {
    errors.push(MISSING_KEY_MESSAGE);
  } else {
    const expected = _sign(waiver, String(key));
    const left = Buffer.from(String(signature), 'utf8');
    const right = Buffer.from(expected, 'utf8');
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      errors.push('signature 校验失败');
    }
  }
  return errors;
}

export const waiverDigest = waiver_digest;
export const collectWaivers = collect_waivers;
export const createWaiver = create_waiver;
export const verifyWaiver = verify_waiver;
