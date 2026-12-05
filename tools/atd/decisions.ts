import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { isDict, loadJson, utcNow, writeJsonAtomic } from './common.js';
import { emitEvent } from './events.js';
import { LockTimeout, runLock } from './locking.js';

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

export interface AskDecisionInput {
  id?: string;
  phase: string;
  agent?: string | null;
  kind: DecisionKind;
  question: string;
  context?: string | null;
  options?: DecisionOption[];
  allowCustom?: boolean;
  blocking?: boolean;
  dedupeKey?: string | null;
  sourceRefs?: Array<Record<string, unknown>>;
  expiresAt?: string | null;
}

export interface ListDecisionsResult {
  items: DecisionRecord[];
  errors: string[];
}

export function decisionsDir(runDir: string): string {
  return join(runDir, 'decisions');
}

function runMetadata(runDir: string): { run_id: string; project_id: string } {
  const path = join(runDir, 'run.json');
  if (!existsSync(path)) {
    throw new DecisionError('invalid_request', `缺少 run.json：${path}`);
  }
  let run: Record<string, unknown>;
  try {
    run = loadJson(path);
  } catch (error) {
    throw new DecisionError(
      'invalid_request',
      `run.json 不可读：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const runId = typeof run['run_id'] === 'string' ? run['run_id'] : '';
  const projectId =
    typeof run['project_id'] === 'string' ? run['project_id'] : '';
  if (!runId || !projectId) {
    throw new DecisionError('invalid_request', 'run.json 缺少 run_id/project_id');
  }
  return { run_id: runId, project_id: projectId };
}

function readRecord(runDir: string, id: string): DecisionRecord {
  const path = decisionPath(runDir, id);
  if (!existsSync(path)) {
    throw new DecisionError('unknown_decision', `未知决策：${id}`);
  }
  let data: unknown;
  try {
    data = loadJson(path);
  } catch (error) {
    throw new DecisionError(
      'io_error',
      `决策记录不可读：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validateDecisionRecord(data);
}

export function effectiveStatus(
  record: DecisionRecord,
  now = Date.now(),
): DecisionStatus {
  if (record.status === 'open' && record.expires_at !== null) {
    const expiry = Date.parse(record.expires_at);
    if (!Number.isNaN(expiry) && expiry <= now) {
      return 'expired';
    }
  }
  return record.status;
}

function withEffectiveStatus(
  record: DecisionRecord,
  now = Date.now(),
): DecisionRecord {
  const status = effectiveStatus(record, now);
  return status === record.status ? record : { ...record, status };
}

function sanitizePhase(phase: string): string {
  const value = phase.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 24);
  return value || 'RUN';
}

function compactUtc(): string {
  return utcNow().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function generateId(phase: string): string {
  return `DEC-${sanitizePhase(phase)}-${compactUtc()}-${randomBytes(2).toString('hex')}`;
}

function locked(runDir: string): never {
  throw new DecisionError('locked', `等待运行锁超时：${runDir}`);
}

export function askDecision(
  runDir: string,
  input: AskDecisionInput,
): DecisionRecord {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const meta = runMetadata(runDir);
      if (input.dedupeKey) {
        const existing = listDecisions(runDir, { status: 'open' }).items.find(
          (item) => item.dedupe_key === input.dedupeKey,
        );
        if (existing) {
          return existing;
        }
      }

      const options = (input.options ?? []).map((option) => ({ ...option }));
      const allowCustom = input.allowCustom === true;
      if (input.kind === 'confirm' && options.length === 0 && !allowCustom) {
        throw new DecisionError(
          'invalid_request',
          'confirm 决策需要选项或允许自由文本',
        );
      }

      let id: string;
      if (input.id) {
        validateDecisionId(input.id);
        if (existsSync(decisionPath(runDir, input.id))) {
          throw new DecisionError('invalid_request', `决策已存在：${input.id}`);
        }
        id = input.id;
      } else {
        id = generateId(input.phase);
        while (existsSync(decisionPath(runDir, id))) {
          id = generateId(input.phase);
        }
      }

      const record: DecisionRecord = {
        schema_version: '1.0',
        decision_id: id,
        run_id: meta.run_id,
        project_id: meta.project_id,
        phase: input.phase,
        agent: input.agent ?? null,
        kind: input.kind,
        question: input.question,
        context: input.context ?? null,
        options,
        allow_custom: allowCustom,
        blocking: input.blocking !== false,
        dedupe_key: input.dedupeKey ?? null,
        source_refs: (input.sourceRefs ?? []).map((ref) => ({ ...ref })),
        status: 'open',
        answer: null,
        answered_via: null,
        answered_by: null,
        created_at: utcNow(),
        answered_at: null,
        expires_at: input.expiresAt ?? null,
        consumed_at: null,
      };
      validateDecisionRecord(record);
      writeJsonAtomic(decisionPath(runDir, id), record);
      emitEvent(runDir, 'decision_required', {
        phase: record.phase,
        agent: record.agent,
        message: record.question,
        decision_id: record.decision_id,
        kind: record.kind,
      });
      return record;
    });
  } catch (error) {
    if (error instanceof LockTimeout) {
      locked(runDir);
    }
    throw error;
  }
}

export function listDecisions(
  runDir: string,
  options: { status?: DecisionStatus | 'all' } = {},
): ListDecisionsResult {
  const directory = decisionsDir(runDir);
  const items: DecisionRecord[] = [];
  const errors: string[] = [];
  if (!existsSync(directory)) {
    return { items, errors };
  }
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .sort();
  } catch (error) {
    errors.push(
      `decisions/: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { items, errors };
  }
  for (const name of names) {
    try {
      const record = validateDecisionRecord(loadJson(join(directory, name)));
      const item = withEffectiveStatus(record);
      if (
        !options.status ||
        options.status === 'all' ||
        item.status === options.status
      ) {
        items.push(item);
      }
    } catch (error) {
      errors.push(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  items.sort(
    (a, b) =>
      a.created_at.localeCompare(b.created_at) ||
      a.decision_id.localeCompare(b.decision_id),
  );
  return { items, errors };
}

export function getDecision(runDir: string, id: string): DecisionRecord {
  return withEffectiveStatus(readRecord(runDir, id));
}

export function consumeDecision(
  runDir: string,
  id: string,
  _by: string | null = null,
): DecisionRecord {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const record = readRecord(runDir, id);
      if (effectiveStatus(record) !== 'answered') {
        throw new DecisionError(
          'invalid_request',
          '只能消费已回答的决策',
          record,
        );
      }
      if (record.consumed_at) {
        return record;
      }
      const updated: DecisionRecord = { ...record, consumed_at: utcNow() };
      writeJsonAtomic(decisionPath(runDir, id), updated);
      return updated;
    });
  } catch (error) {
    if (error instanceof LockTimeout) {
      locked(runDir);
    }
    throw error;
  }
}

export function cancelDecision(
  runDir: string,
  id: string,
  reason: string | null = null,
): DecisionRecord {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const record = readRecord(runDir, id);
      const status = effectiveStatus(record);
      if (status !== 'open' && status !== 'expired') {
        throw new DecisionError(
          'invalid_request',
          '只能取消 open/expired 的决策',
          record,
        );
      }
      const updated: DecisionRecord = {
        ...record,
        status: 'cancelled',
        answer: null,
        answered_via: null,
        answered_by: null,
        answered_at: null,
      };
      writeJsonAtomic(decisionPath(runDir, id), updated);
      emitEvent(runDir, 'decision_resolved', {
        phase: updated.phase,
        agent: updated.agent,
        status: 'cancelled',
        message: reason ?? '已取消',
        decision_id: updated.decision_id,
        kind: updated.kind,
        via: 'tool',
      });
      return updated;
    });
  } catch (error) {
    if (error instanceof LockTimeout) {
      locked(runDir);
    }
    throw error;
  }
}

export interface AnswerDecisionInput {
  optionId?: string | null;
  custom?: string | null;
  via: AnsweredVia;
  by?: string | null;
  noNotify?: boolean;
}

export interface AnswerResult {
  ok: boolean;
  error?: DecisionErrorCode;
  message?: string;
  decision?: DecisionRecord;
  notified?: boolean;
}

export function buildDecisionNotification(record: DecisionRecord): string {
  const answer = (record.answer?.text ?? '').replace(/\s+/g, ' ').trim();
  return (
    `ATD decision ${record.decision_id} answered in console: ${answer}. ` +
    `Run ${record.run_id} can continue; use get-decision.`
  );
}

export function notifyClaudeCodeSession(record: DecisionRecord): boolean {
  if (process.env.ATD_DECISION_NOTIFY !== '1') {
    return false;
  }
  const socketPath = process.env.CLAUDE_CODE_MESSAGING_SOCKET;
  const token = process.env.CLAUDE_CODE_MESSAGING_TOKEN;
  if (!socketPath || !token) {
    return false;
  }
  const message = buildDecisionNotification(record);
  // The payload beyond the auth line is not documented; best effort only.
  const script = `
const net = require('node:net');
const socket = net.connect(process.env.ATD_NOTIFY_SOCKET);
socket.on('error', () => process.exit(1));
socket.write(JSON.stringify({ type: 'auth', token: process.env.ATD_NOTIFY_TOKEN }) + '\\n' + process.env.ATD_NOTIFY_MESSAGE);
socket.end(() => process.exit(0));
`;
  const result = spawnSync(process.execPath, ['-e', script], {
    env: {
      ...process.env,
      ATD_NOTIFY_SOCKET: socketPath,
      ATD_NOTIFY_TOKEN: token,
      ATD_NOTIFY_MESSAGE: message,
    },
    timeout: 1000,
  });
  return result.status === 0;
}

function sameAnswer(
  record: DecisionRecord,
  input: AnswerDecisionInput,
): boolean {
  const answer = record.answer;
  if (!answer) {
    return false;
  }
  const hasOption = input.optionId !== undefined && input.optionId !== null;
  const hasCustom = input.custom !== undefined && input.custom !== null;
  if (hasOption) {
    return answer.option_id === input.optionId && answer.custom === null;
  }
  if (hasCustom) {
    return answer.option_id === null && answer.custom === input.custom;
  }
  return false;
}

export function answerDecision(
  runDir: string,
  id: string,
  input: AnswerDecisionInput,
): AnswerResult {
  if (input.via !== 'cli' && input.via !== 'console') {
    return {
      ok: false,
      error: 'invalid_request',
      message: 'via 必须是 cli 或 console',
    };
  }

  let wrote = false;
  let result: AnswerResult;
  try {
    result = runLock(runDir, { timeout: 2 }, () => {
      const record = readRecord(runDir, id);
      const status = effectiveStatus(record);
      if (status === 'expired') {
        return {
          ok: false,
          error: 'expired',
          message: '决策已过期',
          decision: withEffectiveStatus(record),
        };
      }
      if (status === 'cancelled') {
        return {
          ok: false,
          error: 'invalid_request',
          message: '决策已取消',
          decision: record,
        };
      }

      const hasOption = input.optionId !== undefined && input.optionId !== null;
      const hasCustom = input.custom !== undefined && input.custom !== null;
      if (hasOption === hasCustom) {
        throw new DecisionError(
          'invalid_request',
          '必须且只能提供 optionId 或 custom',
          record,
        );
      }

      if (status === 'answered') {
        if (sameAnswer(record, input)) {
          return { ok: true, decision: record, notified: false };
        }
        return {
          ok: false,
          error: 'already_answered',
          message: '决策已在另一处回答',
          decision: record,
        };
      }

      let answer: DecisionAnswer;
      if (hasOption) {
        const option = record.options.find((item) => item.id === input.optionId);
        if (!option) {
          return {
            ok: false,
            error: 'invalid_option',
            message: `未知选项：${String(input.optionId)}`,
            decision: record,
          };
        }
        answer = { option_id: option.id, text: option.label, custom: null };
      } else {
        if (!record.allow_custom) {
          return {
            ok: false,
            error: 'invalid_option',
            message: '该决策不允许自由文本',
            decision: record,
          };
        }
        const custom = typeof input.custom === 'string' ? input.custom : '';
        if (!custom.trim()) {
          return {
            ok: false,
            error: 'invalid_option',
            message: '自由文本不能为空',
            decision: record,
          };
        }
        answer = { option_id: null, text: custom, custom };
      }

      const updated: DecisionRecord = {
        ...record,
        status: 'answered',
        answer,
        answered_via: input.via,
        answered_by:
          input.by ??
          (input.via === 'console' ? 'local:console' : 'local:session'),
        answered_at: utcNow(),
      };
      writeJsonAtomic(decisionPath(runDir, id), updated);
      emitEvent(runDir, 'decision_resolved', {
        phase: updated.phase,
        agent: updated.agent,
        status: 'answered',
        message: answer.text,
        decision_id: updated.decision_id,
        kind: updated.kind,
        via: input.via,
      });
      wrote = true;
      return { ok: true, decision: updated, notified: false };
    });
  } catch (error) {
    if (error instanceof LockTimeout) {
      return {
        ok: false,
        error: 'locked',
        message: `等待运行锁超时：${runDir}`,
      };
    }
    if (error instanceof DecisionError) {
      return {
        ok: false,
        error: error.code,
        message: error.message,
        ...(error.decision ? { decision: error.decision } : {}),
      };
    }
    throw error;
  }

  if (result.ok && wrote && input.via === 'console' && input.noNotify !== true) {
    result = {
      ...result,
      notified: notifyClaudeCodeSession(result.decision as DecisionRecord),
    };
  }
  return result;
}
