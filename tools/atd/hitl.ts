/** 阶段级人工评审记录：模型、校验与磁盘布局。 */
import { join } from 'node:path';

import { isDict } from './common.js';
import type { HitlStage } from './hitl_config.js';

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
