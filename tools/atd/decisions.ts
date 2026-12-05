import { join } from 'node:path';

import { isDict } from './common.js';

export type DecisionKind = 'clarify' | 'choose' | 'confirm';
export type DecisionStatus = 'open' | 'answered' | 'expired' | 'cancelled';
export type AnsweredVia = 'cli' | 'console';

export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
}

export interface DecisionAnswer {
  option_id: string | null;
  text: string;
  custom: string | null;
}

export interface DecisionRecord {
  schema_version: '1.0';
  decision_id: string;
  run_id: string;
  project_id: string;
  phase: string;
  agent: string | null;
  kind: DecisionKind;
  question: string;
  context: string | null;
  options: DecisionOption[];
  allow_custom: boolean;
  blocking: boolean;
  dedupe_key: string | null;
  source_refs: Array<Record<string, unknown>>;
  status: DecisionStatus;
  answer: DecisionAnswer | null;
  answered_via: AnsweredVia | null;
  answered_by: string | null;
  created_at: string;
  answered_at: string | null;
  expires_at: string | null;
  consumed_at: string | null;
}

export type DecisionErrorCode =
  | 'invalid_request'
  | 'invalid_option'
  | 'unknown_decision'
  | 'already_answered'
  | 'expired'
  | 'locked'
  | 'io_error';

export class DecisionError extends Error {
  code: DecisionErrorCode;
  decision?: DecisionRecord;

  constructor(
    code: DecisionErrorCode,
    message: string,
    decision?: DecisionRecord,
  ) {
    super(message);
    this.name = 'DecisionError';
    this.code = code;
    this.decision = decision;
  }
}

const DECISION_ID_RE = /^DEC-[A-Za-z0-9._-]{1,64}$/;
const OPTION_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const KINDS = new Set<string>(['clarify', 'choose', 'confirm']);
const STATUSES = new Set<string>([
  'open',
  'answered',
  'expired',
  'cancelled',
]);

function fail(message: string): never {
  throw new DecisionError('invalid_request', message);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    fail(`${field} 必须是非空字符串`);
  }
  return value;
}

function nullableString(value: unknown, field: string): string | null {
  if (value !== null && typeof value !== 'string') {
    fail(`${field} 必须是字符串或 null`);
  }
  return value as string | null;
}

export function validateDecisionId(id: string): void {
  if (typeof id !== 'string' || !DECISION_ID_RE.test(id)) {
    throw new DecisionError('invalid_request', `非法决策 ID：${String(id)}`);
  }
}

export function decisionPath(runDir: string, id: string): string {
  validateDecisionId(id);
  return join(runDir, 'decisions', `${id}.json`);
}

export function validateDecisionRecord(value: unknown): DecisionRecord {
  if (!isDict(value)) {
    fail('决策记录必须是对象');
  }
  const record = value as Record<string, unknown>;

  if (record['schema_version'] !== '1.0') {
    fail('schema_version 必须为 1.0');
  }
  validateDecisionId(requiredString(record['decision_id'], 'decision_id'));
  requiredString(record['run_id'], 'run_id');
  requiredString(record['project_id'], 'project_id');
  requiredString(record['phase'], 'phase');
  nullableString(record['agent'], 'agent');
  if (!KINDS.has(String(record['kind']))) {
    fail('kind 非法');
  }
  requiredString(record['question'], 'question');
  nullableString(record['context'], 'context');

  if (!Array.isArray(record['options'])) {
    fail('options 必须是数组');
  }
  const optionIds = new Set<string>();
  for (const rawOption of record['options']) {
    if (!isDict(rawOption)) {
      fail('options 项必须是对象');
    }
    const optionId = requiredString(rawOption['id'], 'options[].id');
    if (!OPTION_ID_RE.test(optionId)) {
      fail(`option id 非法：${optionId}`);
    }
    if (optionIds.has(optionId)) {
      fail(`option id 重复：${optionId}`);
    }
    optionIds.add(optionId);
    requiredString(rawOption['label'], 'options[].label');
    if (
      rawOption['description'] !== undefined &&
      typeof rawOption['description'] !== 'string'
    ) {
      fail('options[].description 必须是字符串');
    }
  }

  if (typeof record['allow_custom'] !== 'boolean') {
    fail('allow_custom 必须是布尔值');
  }
  if (typeof record['blocking'] !== 'boolean') {
    fail('blocking 必须是布尔值');
  }
  nullableString(record['dedupe_key'], 'dedupe_key');

  if (!Array.isArray(record['source_refs'])) {
    fail('source_refs 必须是数组');
  }
  for (const ref of record['source_refs']) {
    if (!isDict(ref)) {
      fail('source_refs 项必须是对象');
    }
  }

  const status = String(record['status']);
  if (!STATUSES.has(status)) {
    fail('status 非法');
  }
  const answer = record['answer'];
  if (status === 'answered') {
    if (!isDict(answer)) {
      fail('answered 决策必须有 answer');
    }
    if (answer['option_id'] !== null && typeof answer['option_id'] !== 'string') {
      fail('answer.option_id 必须是字符串或 null');
    }
    requiredString(answer['text'], 'answer.text');
    if (answer['custom'] !== null && typeof answer['custom'] !== 'string') {
      fail('answer.custom 必须是字符串或 null');
    }
    if (record['answered_via'] !== 'cli' && record['answered_via'] !== 'console') {
      fail('answered_via 非法');
    }
    requiredString(record['answered_at'], 'answered_at');
  } else {
    if (answer !== null) {
      fail('未回答的决策 answer 必须为 null');
    }
    if (record['answered_via'] !== null) {
      fail('未回答的决策 answered_via 必须为 null');
    }
    if (record['answered_at'] !== null) {
      fail('未回答的决策 answered_at 必须为 null');
    }
  }

  nullableString(record['answered_by'], 'answered_by');
  requiredString(record['created_at'], 'created_at');
  for (const field of ['expires_at', 'consumed_at']) {
    const timestamp = record[field];
    if (timestamp !== null && typeof timestamp !== 'string') {
      fail(`${field} 必须是字符串或 null`);
    }
    if (typeof timestamp === 'string' && Number.isNaN(Date.parse(timestamp))) {
      fail(`${field} 不是可解析的时间`);
    }
  }

  return record as unknown as DecisionRecord;
}
