/** 阶段级人工评审记录：模型、校验与磁盘布局。 */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  canonicalJson,
  isDict,
  loadJson,
  sha256Text,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import { emitEvent } from './events.js';
import type { HitlStage } from './hitl_config.js';
import { computeContentHash } from './lifecycle.js';
import { LockTimeout, runLock } from './locking.js';
import { notifySession } from './notify.js';
import { updatePhase } from './run_state.js';

export type ReviewStatus = 'open' | 'changes_requested' | 'approved' | 'cancelled';
export type ReviewItemKind = 'artifact' | 'test_point' | 'test_case';

export interface ReviewMark {
  item_id: string;
  artifact: string;
  item_kind: ReviewItemKind;
  verdict: 'problem';
  note: string;
  suggestion: string | null;
  content_hash: string;
  created_at: string;
  created_by: string;
  carried_from: string | null;
}

export interface ReviewTarget {
  artifact: string;
  path: string;
  item_kind: ReviewItemKind;
  content_hash: string;
  item_count: number;
}

export interface ReviewRecord {
  schema_version: '1.0';
  review_id: string;
  run_id: string;
  project_id: string;
  dag: string;
  stage: HitlStage;
  phase: string;
  round: number;
  previous_review_id: string | null;
  status: ReviewStatus;
  targets: ReviewTarget[];
  item_hashes: Record<string, string>;
  marks: ReviewMark[];
  changed_items: string[];
  created_at: string;
  created_by: string;
  submitted_at: string | null;
  submitted_by: string | null;
  approved_at: string | null;
  approved_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface ReviewView extends ReviewRecord {
  stale: boolean;
  active: boolean;
}

export type ReviewErrorCode =
  | 'invalid_request'
  | 'invalid_stage'
  | 'invalid_item'
  | 'unknown_review'
  | 'artifact_missing'
  | 'artifact_unchanged'
  | 'gate_not_passed'
  | 'another_review_open'
  | 'review_not_open'
  | 'review_not_active'
  | 'review_pending'
  | 'already_submitted'
  | 'review_stale'
  | 'reopen_required'
  | 'out_of_scope_change'
  | 'locked'
  | 'io_error';

export class ReviewError extends Error {
  code: ReviewErrorCode;
  review?: ReviewRecord;

  constructor(code: ReviewErrorCode, message: string, review?: ReviewRecord) {
    super(message);
    this.name = 'ReviewError';
    this.code = code;
    this.review = review;
  }
}

const REVIEW_ID_RE = /^REV-[A-Za-z0-9._-]{1,64}$/;
const STAGES = new Set<string>([
  'requirement',
  'strategy',
  'test_points',
  'cases',
]);
const STATUSES = new Set<string>([
  'open',
  'changes_requested',
  'approved',
  'cancelled',
]);
const ITEM_KINDS = new Set<string>(['artifact', 'test_point', 'test_case']);
const MAX_NOTE_LENGTH = 4000;

function fail(message: string): never {
  throw new ReviewError('invalid_request', message);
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

function timestamp(value: unknown, field: string, nullable = false): string | null {
  if (value === null && nullable) return null;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    fail(`${field} 不是可解析的时间`);
  }
  return value;
}

export function validateReviewId(id: string): void {
  if (typeof id !== 'string' || !REVIEW_ID_RE.test(id)) {
    throw new ReviewError('invalid_request', `非法评审 ID：${String(id)}`);
  }
}

export function reviewPath(runDir: string, id: string): string {
  validateReviewId(id);
  return join(runDir, 'reviews', `${id}.json`);
}

function validateTarget(value: unknown): ReviewTarget {
  if (!isDict(value)) fail('targets 项必须是对象');
  const target = value as Record<string, unknown>;
  const artifact = requiredString(target['artifact'], 'targets[].artifact');
  const path = requiredString(target['path'], 'targets[].path');
  const itemKind = requiredString(target['item_kind'], 'targets[].item_kind');
  if (!ITEM_KINDS.has(itemKind)) fail('targets[].item_kind 非法');
  const contentHash = requiredString(
    target['content_hash'],
    'targets[].content_hash',
  );
  const itemCount = target['item_count'];
  if (!Number.isInteger(itemCount) || (itemCount as number) < 0) {
    fail('targets[].item_count 必须是非负整数');
  }
  return {
    artifact,
    path,
    item_kind: itemKind as ReviewItemKind,
    content_hash: contentHash,
    item_count: itemCount as number,
  };
}

function validateMark(value: unknown): ReviewMark {
  if (!isDict(value)) fail('marks 项必须是对象');
  const mark = value as Record<string, unknown>;
  const itemId = requiredString(mark['item_id'], 'marks[].item_id');
  const artifact = requiredString(mark['artifact'], 'marks[].artifact');
  const itemKind = requiredString(mark['item_kind'], 'marks[].item_kind');
  if (!ITEM_KINDS.has(itemKind)) fail('marks[].item_kind 非法');
  if (mark['verdict'] !== 'problem') fail('marks[].verdict 必须为 problem');
  const note = requiredString(mark['note'], 'marks[].note');
  if (!note.trim()) fail('marks[].note 不能为空');
  if (note.length > MAX_NOTE_LENGTH) fail('marks[].note 超过长度上限');
  const suggestion = nullableString(mark['suggestion'], 'marks[].suggestion');
  const contentHash = requiredString(
    mark['content_hash'],
    'marks[].content_hash',
  );
  timestamp(mark['created_at'], 'marks[].created_at');
  const createdBy = requiredString(mark['created_by'], 'marks[].created_by');
  let carriedFrom: string | null = null;
  if (mark['carried_from'] !== null && mark['carried_from'] !== undefined) {
    const raw = requiredString(mark['carried_from'], 'marks[].carried_from');
    validateReviewId(raw);
    carriedFrom = raw;
  }
  return {
    item_id: itemId,
    artifact,
    item_kind: itemKind as ReviewItemKind,
    verdict: 'problem',
    note,
    suggestion,
    content_hash: contentHash,
    created_at: mark['created_at'] as string,
    created_by: createdBy,
    carried_from: carriedFrom,
  };
}

export function validateReviewRecord(value: unknown): ReviewRecord {
  if (!isDict(value)) fail('评审记录必须是对象');
  const record = value as Record<string, unknown>;

  if (record['schema_version'] !== '1.0') {
    fail('schema_version 必须为 1.0');
  }
  const reviewId = requiredString(record['review_id'], 'review_id');
  validateReviewId(reviewId);
  const runId = requiredString(record['run_id'], 'run_id');
  const projectId = requiredString(record['project_id'], 'project_id');
  const dag = requiredString(record['dag'], 'dag');
  const stage = requiredString(record['stage'], 'stage');
  if (!STAGES.has(stage)) fail('stage 非法');
  const phase = requiredString(record['phase'], 'phase');
  const round = record['round'];
  if (!Number.isInteger(round) || (round as number) < 1) {
    fail('round 必须是正整数');
  }

  let previousReviewId: string | null = null;
  if (record['previous_review_id'] !== null) {
    previousReviewId = requiredString(
      record['previous_review_id'],
      'previous_review_id',
    );
    validateReviewId(previousReviewId);
  }

  const status = requiredString(record['status'], 'status');
  if (!STATUSES.has(status)) fail('status 非法');

  if (!Array.isArray(record['targets']) || record['targets'].length === 0) {
    fail('targets 必须是非空数组');
  }
  const targets = record['targets'].map(validateTarget);

  if (!isDict(record['item_hashes'])) {
    fail('item_hashes 必须是对象');
  }
  const itemHashes: Record<string, string> = {};
  for (const [key, hash] of Object.entries(record['item_hashes'])) {
    if (typeof hash !== 'string' || hash.length === 0) {
      fail(`item_hashes.${key} 必须是非空字符串`);
    }
    itemHashes[key] = hash;
  }

  if (!Array.isArray(record['marks'])) fail('marks 必须是数组');
  const marks = record['marks'].map(validateMark);

  if (!Array.isArray(record['changed_items'])) {
    fail('changed_items 必须是数组');
  }
  const changedItems = record['changed_items'].map((item) => {
    if (typeof item !== 'string' || item.length === 0) {
      fail('changed_items 项必须是非空字符串');
    }
    return item;
  });

  const createdAt = timestamp(record['created_at'], 'created_at') as string;
  const createdBy = requiredString(record['created_by'], 'created_by');
  const submittedAt = timestamp(record['submitted_at'], 'submitted_at', true);
  const submittedBy = nullableString(record['submitted_by'], 'submitted_by');
  const approvedAt = timestamp(record['approved_at'], 'approved_at', true);
  const approvedBy = nullableString(record['approved_by'], 'approved_by');
  const cancelledAt = timestamp(record['cancelled_at'], 'cancelled_at', true);
  const cancelReason = nullableString(record['cancel_reason'], 'cancel_reason');

  if (status === 'approved' && approvedAt === null) {
    fail('approved 评审必须有 approved_at');
  }
  if (status === 'cancelled' && cancelledAt === null) {
    fail('cancelled 评审必须有 cancelled_at');
  }

  return {
    schema_version: '1.0',
    review_id: reviewId,
    run_id: runId,
    project_id: projectId,
    dag,
    stage: stage as HitlStage,
    phase,
    round: round as number,
    previous_review_id: previousReviewId,
    status: status as ReviewStatus,
    targets,
    item_hashes: itemHashes,
    marks,
    changed_items: changedItems,
    created_at: createdAt,
    created_by: createdBy,
    submitted_at: submittedAt,
    submitted_by: submittedBy,
    approved_at: approvedAt,
    approved_by: approvedBy,
    cancelled_at: cancelledAt,
    cancel_reason: cancelReason,
  };
}

/* ------------------------------------------------------------------ */
/* 阶段映射与评审目标                                                    */
/* ------------------------------------------------------------------ */

type JsonObject = Record<string, unknown>;

interface StageMapping {
  phase: string;
  gate: string;
}

interface TargetSpec {
  artifact: string;
  itemKind: ReviewItemKind;
}

const STAGE_MAP: Record<string, Partial<Record<HitlStage, StageMapping>>> = {
  'first-design': {
    requirement: { phase: 'A1', gate: 'G1' },
    strategy: { phase: 'A3', gate: 'G2' },
    test_points: { phase: 'A5', gate: 'G3' },
    cases: { phase: 'A8', gate: 'G4' },
  },
  change: {
    requirement: { phase: 'C2', gate: 'C-G1' },
    cases: { phase: 'C6', gate: 'C-G4' },
  },
};

const TARGETS: Record<string, Partial<Record<HitlStage, readonly TargetSpec[]>>> = {
  'first-design': {
    requirement: [
      { artifact: 'requirement-ir.json', itemKind: 'artifact' },
      { artifact: 'business-rule-ir.json', itemKind: 'artifact' },
    ],
    strategy: [{ artifact: 'strategy-ir.json', itemKind: 'artifact' }],
    test_points: [{ artifact: 'test-point-ir.json', itemKind: 'test_point' }],
    cases: [{ artifact: 'test-case-ir.json', itemKind: 'test_case' }],
  },
  change: {
    requirement: [{ artifact: 'change-ir.json', itemKind: 'artifact' }],
    cases: [{ artifact: 'test-case-ir.json', itemKind: 'test_case' }],
  },
};

function stageMapping(dag: string, stage: HitlStage): StageMapping | null {
  return STAGE_MAP[dag]?.[stage] ?? null;
}

export function stageForPhase(dag: string, phase: string): HitlStage | null {
  for (const stage of Object.keys(STAGE_MAP[dag] ?? {}) as HitlStage[]) {
    if (STAGE_MAP[dag][stage]?.phase === phase) return stage;
  }
  return null;
}

function gatePassed(run: JsonObject, gate: string): boolean {
  const gates = isDict(run['gates']) ? run['gates'] : {};
  const value = gates[gate];
  return value === 'pass' || value === 'passed';
}

function runHitl(run: JsonObject): Record<string, unknown> | null {
  return isDict(run['hitl']) ? (run['hitl'] as Record<string, unknown>) : null;
}

export function artifactPayloadHash(runDir: string, artifact: string): string {
  const path = join(runDir, 'artifacts', artifact);
  if (!existsSync(path)) {
    throw new ReviewError('artifact_missing', `缺少评审产物：${path}`);
  }
  let data: JsonObject;
  try {
    data = loadJson(path);
  } catch (error) {
    throw new ReviewError(
      'io_error',
      `评审产物不可读：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return computeContentHash(data);
}

const BOOKKEEPING_FIELDS = ['version', 'status', 'change_status', 'lineage'];

export function semanticItemHash(item: Record<string, unknown>): string {
  const projected: JsonObject = { ...item };
  for (const field of BOOKKEEPING_FIELDS) delete projected[field];
  return sha256Text(canonicalJson(projected));
}

function itemId(item: JsonObject, kind: ReviewItemKind): string | null {
  const raw = kind === 'test_point' ? item['id'] : item['case_id'];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function materializeTargets(
  runDir: string,
  dag: string,
  stage: HitlStage,
): { targets: ReviewTarget[]; itemHashes: Record<string, string> } {
  const specs = TARGETS[dag]?.[stage];
  if (!specs) {
    throw new ReviewError('invalid_stage', `阶段 ${stage} 不适用于 ${dag}`);
  }
  const targets: ReviewTarget[] = [];
  const itemHashes: Record<string, string> = {};
  for (const spec of specs) {
    const path = join(runDir, 'artifacts', spec.artifact);
    if (!existsSync(path)) {
      throw new ReviewError('artifact_missing', `缺少评审产物：${path}`);
    }
    let artifact: JsonObject;
    try {
      artifact = loadJson(path);
    } catch (error) {
      throw new ReviewError(
        'io_error',
        `评审产物不可读：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const contentHash = computeContentHash(artifact);
    let itemCount = 1;
    if (spec.itemKind === 'artifact') {
      itemHashes[spec.artifact] = contentHash;
    } else {
      const listKey =
        spec.itemKind === 'test_point' ? 'test_points' : 'test_cases';
      const list = artifact[listKey];
      if (!Array.isArray(list)) {
        throw new ReviewError('io_error', `产物缺少 ${listKey} 数组：${path}`);
      }
      itemCount = list.length;
      for (const item of list) {
        if (!isDict(item)) continue;
        const id = itemId(item, spec.itemKind);
        if (id === null) continue;
        itemHashes[id] = semanticItemHash(item);
      }
    }
    targets.push({
      artifact: spec.artifact,
      path: `artifacts/${spec.artifact}`,
      item_kind: spec.itemKind,
      content_hash: contentHash,
      item_count: itemCount,
    });
  }
  return { targets, itemHashes };
}

/* ------------------------------------------------------------------ */
/* 读取与轮次                                                            */
/* ------------------------------------------------------------------ */

function reviewsDir(runDir: string): string {
  return join(runDir, 'reviews');
}

function readAllReviews(runDir: string): {
  records: ReviewRecord[];
  errors: string[];
} {
  const directory = reviewsDir(runDir);
  const records: ReviewRecord[] = [];
  const errors: string[] = [];
  if (!existsSync(directory)) return { records, errors };
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
      .sort();
  } catch (error) {
    errors.push(
      `reviews/: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { records, errors };
  }
  for (const name of names) {
    try {
      records.push(validateReviewRecord(loadJson(join(directory, name))));
    } catch (error) {
      errors.push(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return { records, errors };
}

function newer(a: ReviewRecord, b: ReviewRecord): boolean {
  if (a.round !== b.round) return a.round > b.round;
  const byTime = a.created_at.localeCompare(b.created_at);
  if (byTime !== 0) return byTime > 0;
  return a.review_id.localeCompare(b.review_id) > 0;
}

function latestMap(records: ReviewRecord[]): Map<HitlStage, ReviewRecord> {
  const latest = new Map<HitlStage, ReviewRecord>();
  for (const record of records) {
    const current = latest.get(record.stage);
    if (!current || newer(record, current)) latest.set(record.stage, record);
  }
  return latest;
}

/**
 * 只允许变更 active 轮（每个 stage 的最新一轮）。旧轮是不可变历史，
 * 重复 reopen 或取消已被取代的轮次都必须在这里被拒绝。
 */
function assertActiveReview(runDir: string, record: ReviewRecord): void {
  const { records } = readAllReviews(runDir);
  const latest = latestMap(records).get(record.stage);
  if (latest?.review_id !== record.review_id) {
    throw new ReviewError(
      'review_not_active',
      `评审 ${record.review_id} 已被 ${latest?.review_id ?? '<none>'} 取代，` +
        '只能操作当前 active 轮',
      record,
    );
  }
}

function isStaleRecord(runDir: string, record: ReviewRecord): boolean {
  for (const target of record.targets) {
    try {
      if (artifactPayloadHash(runDir, target.artifact) !== target.content_hash) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function viewOf(
  runDir: string,
  record: ReviewRecord,
  latest: Map<HitlStage, ReviewRecord>,
  computeStale: boolean,
): ReviewView {
  return {
    ...record,
    stale: computeStale ? isStaleRecord(runDir, record) : false,
    active: latest.get(record.stage)?.review_id === record.review_id,
  };
}

function readReview(runDir: string, id: string): ReviewRecord {
  const path = reviewPath(runDir, id);
  if (!existsSync(path)) {
    throw new ReviewError('unknown_review', `未知评审：${id}`);
  }
  try {
    return validateReviewRecord(loadJson(path));
  } catch (error) {
    throw new ReviewError(
      'io_error',
      `评审记录不可读：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function compactUtc(): string {
  return utcNow().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function generateReviewId(stage: HitlStage): string {
  return `REV-${stage}-${compactUtc()}-${randomBytes(2).toString('hex')}`;
}

function locked(runDir: string): never {
  throw new ReviewError('locked', `等待运行锁超时：${runDir}`);
}

/* ------------------------------------------------------------------ */
/* 打开 / 读取 / 列出                                                    */
/* ------------------------------------------------------------------ */

export interface OpenReviewResult {
  review: ReviewRecord;
  created: boolean;
}

export function openReview(
  runDir: string,
  input: { stage: HitlStage; phase?: string },
): OpenReviewResult {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const run = loadJson(join(runDir, 'run.json'));
      const dag = typeof run['dag'] === 'string' ? run['dag'] : 'first-design';
      const mapping = stageMapping(dag, input.stage);
      if (!mapping) {
        throw new ReviewError(
          'invalid_stage',
          `阶段 ${input.stage} 不适用于 ${dag}`,
        );
      }
      const hitl = runHitl(run);
      if (!hitl || hitl[input.stage] !== true) {
        throw new ReviewError(
          'invalid_stage',
          `阶段 ${input.stage} 未启用人工评审`,
        );
      }
      if (input.phase !== undefined && input.phase !== mapping.phase) {
        throw new ReviewError(
          'invalid_request',
          `阶段 ${input.stage} 的评审 phase 应为 ${mapping.phase}，得到 ${input.phase}`,
        );
      }
      if (!gatePassed(run, mapping.gate)) {
        throw new ReviewError(
          'gate_not_passed',
          `技术门禁 ${mapping.gate} 尚未通过`,
        );
      }

      const { records } = readAllReviews(runDir);
      const latest = latestMap(records);
      const existing = latest.get(input.stage) ?? null;

      if (existing && existing.status !== 'cancelled') {
        const current = materializeTargets(runDir, dag, input.stage);
        const recorded = new Map(
          existing.targets.map((target) => [target.artifact, target.content_hash]),
        );
        const changed = current.targets.some(
          (target) => recorded.get(target.artifact) !== target.content_hash,
        );
        if (changed) {
          throw new ReviewError(
            'reopen_required',
            `评审 ${existing.review_id} 打开后产物已变化，请使用 reopen-review`,
            existing,
          );
        }
        return { review: existing, created: false };
      }

      for (const [stage, record] of latest) {
        if (stage === input.stage) continue;
        if (record.status === 'open' || record.status === 'changes_requested') {
          throw new ReviewError(
            'another_review_open',
            `阶段 ${stage} 仍有未完成评审：${record.review_id}`,
            record,
          );
        }
      }

      const { targets, itemHashes } = materializeTargets(
        runDir,
        dag,
        input.stage,
      );
      const meta = {
        run_id: String(run['run_id'] ?? ''),
        project_id: String(run['project_id'] ?? ''),
      };
      if (!meta.run_id || !meta.project_id) {
        throw new ReviewError('invalid_request', 'run.json 缺少 run_id/project_id');
      }

      let reviewId = generateReviewId(input.stage);
      while (existsSync(reviewPath(runDir, reviewId))) {
        reviewId = generateReviewId(input.stage);
      }

      const record: ReviewRecord = {
        schema_version: '1.0',
        review_id: reviewId,
        run_id: meta.run_id,
        project_id: meta.project_id,
        dag,
        stage: input.stage,
        phase: mapping.phase,
        round: existing ? existing.round + 1 : 1,
        previous_review_id: existing ? existing.review_id : null,
        status: 'open',
        targets,
        item_hashes: itemHashes,
        marks: [],
        changed_items: [],
        created_at: utcNow(),
        created_by: 'local:session',
        submitted_at: null,
        submitted_by: null,
        approved_at: null,
        approved_by: null,
        cancelled_at: null,
        cancel_reason: null,
      };
      validateReviewRecord(record);
      writeJsonAtomic(reviewPath(runDir, reviewId), record);
      updatePhase(runDir, mapping.phase, 'awaiting_review');
      emitEvent(runDir, 'review_opened', {
        phase: mapping.phase,
        review_id: reviewId,
        stage: input.stage,
        status: 'open',
        message: `评审已打开：${input.stage}`,
      });
      return { review: record, created: true };
    });
  } catch (error) {
    if (error instanceof LockTimeout) locked(runDir);
    throw error;
  }
}

export function getReview(
  runDir: string,
  input: { id?: string; stage?: HitlStage },
): ReviewView {
  const hasId = input.id !== undefined;
  const hasStage = input.stage !== undefined;
  if (hasId === hasStage) {
    throw new ReviewError('invalid_request', '必须且只能提供 id 或 stage');
  }
  if (hasId) {
    const record = readReview(runDir, input.id as string);
    const { records } = readAllReviews(runDir);
    const latest = latestMap(records);
    return viewOf(runDir, record, latest, true);
  }
  const { records } = readAllReviews(runDir);
  const latest = latestMap(records);
  const record = latest.get(input.stage as HitlStage);
  if (!record) {
    throw new ReviewError(
      'unknown_review',
      `阶段 ${String(input.stage)} 没有评审记录`,
    );
  }
  return viewOf(runDir, record, latest, true);
}

export interface ListReviewsResult {
  items: ReviewView[];
  errors: string[];
}

export function listReviews(
  runDir: string,
  options: {
    stage?: HitlStage;
    status?: ReviewStatus | 'all';
    allRounds?: boolean;
  } = {},
): ListReviewsResult {
  const { records, errors } = readAllReviews(runDir);
  const latest = latestMap(records);
  let selected = options.allRounds
    ? records
    : Array.from(latest.values());
  if (options.stage) {
    selected = selected.filter((record) => record.stage === options.stage);
  }
  if (options.status && options.status !== 'all') {
    selected = selected.filter((record) => record.status === options.status);
  }
  const items = selected
    .map((record) => viewOf(runDir, record, latest, false))
    .sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) ||
        a.review_id.localeCompare(b.review_id),
    );
  return { items, errors };
}

/* ------------------------------------------------------------------ */
/* 标记 / 提交 / 取消                                                    */
/* ------------------------------------------------------------------ */

function markTargetFor(
  record: ReviewRecord,
  itemId: string,
): { artifact: string; item_kind: ReviewItemKind } | null {
  for (const target of record.targets) {
    if (target.item_kind !== 'artifact' && itemId in record.item_hashes) {
      return { artifact: target.artifact, item_kind: target.item_kind };
    }
  }
  for (const target of record.targets) {
    if (target.item_kind === 'artifact' && target.artifact === itemId) {
      return { artifact: target.artifact, item_kind: 'artifact' };
    }
  }
  return null;
}

function writeRecord(runDir: string, record: ReviewRecord): void {
  validateReviewRecord(record);
  writeJsonAtomic(reviewPath(runDir, record.review_id), record);
}

export interface MarkReviewInput {
  itemId: string;
  note: string;
  suggestion?: string | null;
  by?: string | null;
}

export function markReviewItem(
  runDir: string,
  id: string,
  input: MarkReviewInput,
): ReviewRecord {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const record = readReview(runDir, id);
      assertActiveReview(runDir, record);
      if (record.status !== 'open') {
        throw new ReviewError(
          'review_not_open',
          `评审 ${id} 当前状态为 ${record.status}，不能标记`,
          record,
        );
      }
      const note = typeof input.note === 'string' ? input.note : '';
      if (!note.trim()) {
        throw new ReviewError('invalid_request', '问题说明不能为空');
      }
      if (note.length > MAX_NOTE_LENGTH) {
        throw new ReviewError('invalid_request', '问题说明超过长度上限');
      }
      if (!(input.itemId in record.item_hashes)) {
        throw new ReviewError(
          'invalid_item',
          `评审 ${id} 不包含条目 ${input.itemId}`,
          record,
        );
      }
      const target = markTargetFor(record, input.itemId);
      if (!target) {
        throw new ReviewError('invalid_item', `无法定位条目 ${input.itemId}`, record);
      }
      const by =
        input.by !== undefined && input.by !== null
          ? String(input.by)
          : 'local:session';
      const suggestion =
        input.suggestion === undefined || input.suggestion === null
          ? null
          : String(input.suggestion);
      const marks = [...record.marks];
      const index = marks.findIndex((mark) => mark.item_id === input.itemId);
      const previous = index === -1 ? null : marks[index];
      const mark: ReviewMark = {
        item_id: input.itemId,
        artifact: target.artifact,
        item_kind: target.item_kind,
        verdict: 'problem',
        note,
        suggestion,
        content_hash: record.item_hashes[input.itemId],
        created_at: utcNow(),
        created_by: by,
        carried_from: previous?.carried_from ?? null,
      };
      if (index === -1) marks.push(mark);
      else marks[index] = mark;
      const updated: ReviewRecord = { ...record, marks };
      writeRecord(runDir, updated);
      emitEvent(runDir, 'review_item_marked', {
        phase: record.phase,
        review_id: record.review_id,
        stage: record.stage,
        item_id: input.itemId,
        status: record.status,
        message: `标记问题：${input.itemId}`,
      });
      return updated;
    });
  } catch (error) {
    if (error instanceof LockTimeout) locked(runDir);
    throw error;
  }
}

export function unmarkReviewItem(
  runDir: string,
  id: string,
  itemId: string,
): ReviewRecord {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const record = readReview(runDir, id);
      assertActiveReview(runDir, record);
      if (record.status !== 'open') {
        throw new ReviewError(
          'review_not_open',
          `评审 ${id} 当前状态为 ${record.status}，不能取消标记`,
          record,
        );
      }
      const marks = record.marks.filter((mark) => mark.item_id !== itemId);
      if (marks.length === record.marks.length) {
        return record;
      }
      const updated: ReviewRecord = { ...record, marks };
      writeRecord(runDir, updated);
      emitEvent(runDir, 'review_item_unmarked', {
        phase: record.phase,
        review_id: record.review_id,
        stage: record.stage,
        item_id: itemId,
        status: record.status,
        message: `取消标记：${itemId}`,
      });
      return updated;
    });
  } catch (error) {
    if (error instanceof LockTimeout) locked(runDir);
    throw error;
  }
}

export function buildReviewNotification(record: ReviewRecord): string {
  return (
    `ATD review ${record.review_id} submitted: ${record.status} ` +
    `(${record.marks.length} items). Run ${record.run_id} can continue; ` +
    'use get-review.'
  );
}

export interface SubmitReviewResult {
  ok: boolean;
  review: ReviewRecord;
  notified?: boolean;
}

export function submitReview(
  runDir: string,
  id: string,
  input: { by?: string | null; noNotify?: boolean } = {},
): SubmitReviewResult {
  let submitted: ReviewRecord;
  try {
    submitted = runLock(runDir, { timeout: 2 }, () => {
      const record = readReview(runDir, id);
      if (record.status !== 'open') {
        throw new ReviewError(
          'already_submitted',
          `评审 ${id} 已提交，当前状态为 ${record.status}`,
          record,
        );
      }
      if (isStaleRecord(runDir, record)) {
        throw new ReviewError(
          'review_stale',
          '评审打开后产物已变化，不能提交通过',
          record,
        );
      }
      const now = utcNow();
      const by =
        input.by !== undefined && input.by !== null
          ? String(input.by)
          : 'local:session';
      const updated: ReviewRecord =
        record.marks.length === 0
          ? {
              ...record,
              status: 'approved',
              approved_at: now,
              approved_by: by,
            }
          : {
              ...record,
              status: 'changes_requested',
              submitted_at: now,
              submitted_by: by,
            };
      writeRecord(runDir, updated);
      emitEvent(runDir, 'review_submitted', {
        phase: record.phase,
        review_id: record.review_id,
        stage: record.stage,
        status: updated.status,
        message: `提交评审：${updated.status}（${updated.marks.length} 条问题）`,
      });
      return updated;
    });
  } catch (error) {
    if (error instanceof LockTimeout) locked(runDir);
    throw error;
  }

  let notified = false;
  if (input.noNotify !== true) {
    notified = notifySession(buildReviewNotification(submitted), 'ATD_REVIEW_NOTIFY');
  }
  return { ok: true, review: submitted, notified };
}

export function cancelReview(
  runDir: string,
  id: string,
  reason: string | null = null,
): ReviewRecord {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const record = readReview(runDir, id);
      assertActiveReview(runDir, record);
      if (record.status !== 'open' && record.status !== 'changes_requested') {
        throw new ReviewError(
          'invalid_request',
          `评审 ${id} 当前状态为 ${record.status}，不能取消`,
          record,
        );
      }
      const updated: ReviewRecord = {
        ...record,
        status: 'cancelled',
        cancelled_at: utcNow(),
        cancel_reason: reason,
      };
      writeRecord(runDir, updated);
      emitEvent(runDir, 'review_cancelled', {
        phase: record.phase,
        review_id: record.review_id,
        stage: record.stage,
        status: 'cancelled',
        message: reason ?? '已取消评审',
      });
      return updated;
    });
  } catch (error) {
    if (error instanceof LockTimeout) locked(runDir);
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* 返工重开与门禁判定                                                    */
/* ------------------------------------------------------------------ */

function payloadChanged(runDir: string, record: ReviewRecord): boolean {
  for (const target of record.targets) {
    if (artifactPayloadHash(runDir, target.artifact) !== target.content_hash) {
      return true;
    }
  }
  return false;
}

export function reopenReview(
  runDir: string,
  id: string,
  options: { items?: string[] } = {},
): ReviewRecord {
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const record = readReview(runDir, id);
      assertActiveReview(runDir, record);
      if (
        record.status !== 'changes_requested' &&
        record.status !== 'open' &&
        record.status !== 'approved'
      ) {
        throw new ReviewError(
          'review_not_open',
          `评审 ${id} 当前状态为 ${record.status}，不能重开`,
          record,
        );
      }
      const run = loadJson(join(runDir, 'run.json'));
      const dag = typeof run['dag'] === 'string' ? run['dag'] : 'first-design';
      const mapping = stageMapping(dag, record.stage);
      if (!mapping) {
        throw new ReviewError('invalid_stage', `阶段 ${record.stage} 不适用于 ${dag}`);
      }
      if (!gatePassed(run, mapping.gate)) {
        throw new ReviewError(
          'gate_not_passed',
          `技术门禁 ${mapping.gate} 尚未通过`,
          record,
        );
      }
      if (!payloadChanged(runDir, record)) {
        throw new ReviewError(
          'artifact_unchanged',
          '返工后产物没有变化，不能重开评审',
          record,
        );
      }
      const current = materializeTargets(runDir, dag, record.stage);
      const perItem = record.targets.some(
        (target) => target.item_kind !== 'artifact',
      );

      const oldMarked = new Set(record.marks.map((mark) => mark.item_id));
      const allowed = new Set(options.items ?? []);
      const carried: ReviewMark[] = [];
      if (perItem) {
        for (const mark of record.marks) {
          const hash = current.itemHashes[mark.item_id];
          if (hash !== undefined && hash === mark.content_hash) {
            carried.push({ ...mark, content_hash: hash, carried_from: record.review_id });
          }
        }
      }

      const changedItems: string[] = [];
      const outOfScope: string[] = [];
      if (perItem) {
        for (const [itemId, hash] of Object.entries(current.itemHashes)) {
          const previous = record.item_hashes[itemId];
          if (previous !== undefined && previous === hash) continue;
          if (oldMarked.has(itemId)) continue;
          if (allowed.has(itemId)) changedItems.push(itemId);
          else outOfScope.push(itemId);
        }
      }
      if (outOfScope.length > 0) {
        outOfScope.sort();
        throw new ReviewError(
          'out_of_scope_change',
          `返工包含未声明条目：${outOfScope.join(', ')}`,
          record,
        );
      }

      let reviewId = generateReviewId(record.stage);
      while (existsSync(reviewPath(runDir, reviewId))) {
        reviewId = generateReviewId(record.stage);
      }
      const next: ReviewRecord = {
        ...record,
        review_id: reviewId,
        round: record.round + 1,
        previous_review_id: record.review_id,
        status: 'open',
        targets: current.targets,
        item_hashes: current.itemHashes,
        marks: carried,
        changed_items: changedItems.sort(),
        created_at: utcNow(),
        created_by: 'local:session',
        submitted_at: null,
        submitted_by: null,
        approved_at: null,
        approved_by: null,
        cancelled_at: null,
        cancel_reason: null,
      };
      writeRecord(runDir, next);
      emitEvent(runDir, 'review_reopened', {
        phase: next.phase,
        review_id: reviewId,
        stage: next.stage,
        status: 'open',
        message:
          `第 ${next.round} 轮，携带 ${carried.length} 条问题，` +
          `变更 ${changedItems.length} 条`,
      });
      return next;
    });
  } catch (error) {
    if (error instanceof LockTimeout) locked(runDir);
    throw error;
  }
}

export interface CheckReviewResult {
  ok: boolean;
  required: boolean;
  stage: HitlStage;
  review_id: string | null;
  status: ReviewStatus | null;
  error?: string;
  blockers: string[];
}

export function checkReview(
  runDir: string,
  stage: HitlStage,
): CheckReviewResult {
  const base: CheckReviewResult = {
    ok: true,
    required: false,
    stage,
    review_id: null,
    status: null,
    blockers: [],
  };
  const run = loadJson(join(runDir, 'run.json'));
  const dag = typeof run['dag'] === 'string' ? run['dag'] : 'first-design';
  const hitl = runHitl(run);
  const mapping = stageMapping(dag, stage);
  if (!mapping || !hitl || hitl[stage] !== true) {
    return base;
  }

  const result: CheckReviewResult = { ...base, required: true };
  const { records } = readAllReviews(runDir);
  const record = latestMap(records).get(stage);
  if (!record) {
    result.ok = false;
    result.error = 'review_required';
    result.blockers = [`阶段 ${stage} 尚未打开评审`];
    return result;
  }
  result.review_id = record.review_id;
  result.status = record.status;
  if (!gatePassed(run, mapping.gate)) {
    result.ok = false;
    result.error = 'gate_not_passed';
    result.blockers = [`技术门禁 ${mapping.gate} 尚未通过`];
    return result;
  }
  if (record.status === 'approved') {
    if (isStaleRecord(runDir, record)) {
      result.ok = false;
      result.error = 'review_stale';
      result.blockers = ['评审通过后产物又发生变化'];
      return result;
    }
    return result;
  }
  if (record.status === 'open' || record.status === 'changes_requested') {
    result.ok = false;
    result.error = 'review_pending';
    result.blockers = [`评审 ${record.review_id} 尚未通过`];
    return result;
  }
  result.ok = false;
  result.error = 'review_required';
  result.blockers = [`阶段 ${stage} 没有有效评审`];
  return result;
}

export function checkReviewForPhase(
  runDir: string,
  phase: string,
): CheckReviewResult | null {
  const run = loadJson(join(runDir, 'run.json'));
  const dag = typeof run['dag'] === 'string' ? run['dag'] : 'first-design';
  const stage = stageForPhase(dag, phase);
  if (!stage) return null;
  return checkReview(runDir, stage);
}
