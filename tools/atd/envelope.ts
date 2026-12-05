/** 代理信封：类型定义、校验、幂等 JSONL 追加与读取。 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { pyJsonDumps, repoRoot, sha256Text, utcNow } from './common.js';
import { runLock } from './locking.js';
import { schemaForArtifact, validateArtifact } from './validate.js';

export type EnvelopeKind =
  | 'task'
  | 'result'
  | 'finding'
  | 'decision_request'
  | 'decision_answer'
  | 'heartbeat'
  | 'error';

export type EnvelopePriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type EnvelopeStatus = 'pending' | 'claimed' | 'done' | 'failed' | 'dead';

export interface AgentEnvelope {
  envelope_id: string;
  run_id: string;
  stage: string;
  task_id: string;
  parent_task_id?: string | null;
  kind: EnvelopeKind;
  from_role: string;
  to_topic: string;
  payload_ref?: string | null;
  payload_hash?: string | null;
  schema_id?: string | null;
  correlation_id: string;
  causation_id?: string | null;
  trace_id?: string | null;
  idempotency_key: string;
  attempt: number;
  lease_until?: string | null;
  deadline?: string | null;
  priority?: EnvelopePriority;
  visibility?: string[];
  token_budget?: number | null;
  created_at: string;
  content_hash?: string | null;
  status?: EnvelopeStatus;
}

export type EnvelopeInput = Partial<AgentEnvelope> &
  Pick<AgentEnvelope, 'run_id' | 'stage' | 'task_id' | 'kind' | 'from_role' | 'to_topic'>;

const SCHEMAS_DIR = join(repoRoot(), 'schemas');
const ENVELOPES_FILE = join('logs', 'envelopes.jsonl');

function envelopesPath(runDir: string): string {
  return join(runDir, ENVELOPES_FILE);
}

function contentHash(envelope: AgentEnvelope): string {
  const content = pyJsonDumps({ ...envelope, content_hash: null }, { sortKeys: true });
  return sha256Text(content);
}

/** 由稳定身份字段推导信封 ID，保证同一次投递可重复生成同一 ID。 */
function derivedEnvelopeId(input: EnvelopeInput, idempotencyKey: string, attempt: number): string {
  const identity = [
    input.run_id,
    input.stage,
    input.task_id,
    input.kind,
    idempotencyKey,
    String(attempt),
  ].join('\u0000');
  return `ENV-${sha256Text(identity).slice(7, 23)}`;
}

/**
 * 创建信封并补齐稳定默认值。
 *
 * 未提供 `idempotency_key` 时按 `run_id:stage:task_id:kind` 推导，
 * 未提供 `envelope_id` 时按身份字段哈希推导，因此同一投递可重复生成。
 */
export function createEnvelope(input: EnvelopeInput): AgentEnvelope {
  const idempotencyKey =
    input.idempotency_key ?? `${input.run_id}:${input.stage}:${input.task_id}:${input.kind}`;
  const attempt = input.attempt ?? 0;
  const envelope: AgentEnvelope = {
    envelope_id: input.envelope_id ?? derivedEnvelopeId(input, idempotencyKey, attempt),
    run_id: input.run_id,
    stage: input.stage,
    task_id: input.task_id,
    parent_task_id: input.parent_task_id ?? null,
    kind: input.kind,
    from_role: input.from_role,
    to_topic: input.to_topic,
    payload_ref: input.payload_ref ?? null,
    payload_hash: input.payload_hash ?? null,
    schema_id: input.schema_id ?? null,
    correlation_id: input.correlation_id ?? input.task_id,
    causation_id: input.causation_id ?? null,
    trace_id: input.trace_id ?? null,
    idempotency_key: idempotencyKey,
    attempt,
    lease_until: input.lease_until ?? null,
    deadline: input.deadline ?? null,
    priority: input.priority ?? 'MEDIUM',
    visibility: input.visibility ? [...input.visibility] : [],
    token_budget: input.token_budget ?? null,
    created_at: input.created_at ?? utcNow(),
    content_hash: null,
    status: input.status ?? 'pending',
  };
  envelope.content_hash = input.content_hash ?? contentHash(envelope);
  return envelope;
}

/** 按 `agent-envelope.schema.json` 校验；返回空数组表示有效。 */
export function validateEnvelope(value: unknown): string[] {
  try {
    const schemaPath = schemaForArtifact('agent_envelope', SCHEMAS_DIR);
    return validateArtifact(value, schemaPath, SCHEMAS_DIR);
  } catch (error) {
    return [`无法校验 agent_envelope：${error instanceof Error ? error.message : String(error)}`];
  }
}

function decodeStore(path: string): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
}

function parseEnvelopeLine(line: string): AgentEnvelope | null {
  try {
    const data: unknown = JSON.parse(line);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
    const record = data as Record<string, unknown>;
    if (typeof record['envelope_id'] !== 'string' || !record['envelope_id']) return null;
    if (typeof record['idempotency_key'] !== 'string' || !record['idempotency_key']) return null;
    return record as unknown as AgentEnvelope;
  } catch {
    return null;
  }
}

function readEnvelopesUnlocked(runDir: string): AgentEnvelope[] {
  const path = envelopesPath(runDir);
  if (!existsSync(path)) return [];
  let text: string;
  try {
    text = decodeStore(path);
  } catch {
    return [];
  }
  const envelopes: AgentEnvelope[] = [];
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const line = raw.trim();
    if (!line) continue;
    const envelope = parseEnvelopeLine(line);
    if (envelope) envelopes.push(envelope);
  }
  return envelopes;
}

/**
 * 在运行锁内追加信封，按 `idempotency_key` 去重。
 *
 * 已存在相同 `idempotency_key` 时返回 `duplicate` 且不写入。
 */
export function appendEnvelope(
  runDir: string,
  envelope: AgentEnvelope,
): 'appended' | 'duplicate' {
  return runLock(runDir, () => {
    const existing = readEnvelopesUnlocked(runDir);
    if (existing.some((item) => item.idempotency_key === envelope.idempotency_key)) {
      return 'duplicate';
    }
    const path = envelopesPath(runDir);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, pyJsonDumps(envelope) + '\n', 'utf8');
    return 'appended';
  });
}

/** 读取 `<runDir>/logs/envelopes.jsonl`；缺失或损坏时返回可读结果而非抛错。 */
export function readEnvelopes(runDir: string): AgentEnvelope[] {
  return readEnvelopesUnlocked(runDir);
}
