import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  ReviewError,
  reviewPath,
  validateReviewId,
  validateReviewRecord,
} from '../hitl.js';
import { repoPath } from './helpers.js';

export function sampleReview(
  overrides: Record<string, unknown> = {},
): Record<string, any> {
  const marks = overrides.marks ?? [
    {
      item_id: 'TC-005',
      artifact: 'test-case-ir.json',
      item_kind: 'test_case',
      verdict: 'problem',
      note: '步骤 3 缺少权限为只读时的预期结果。',
      suggestion: '补充只读角色的拒绝/降级行为。',
      content_hash: 'sha256:abc',
      created_at: '2026-12-05T10:20:00Z',
      created_by: 'local:console',
      carried_from: null,
    },
  ];
  return {
    schema_version: '1.0',
    review_id: 'REV-cases-20261205T101500Z-1a2b',
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    stage: 'cases',
    phase: 'A8',
    round: 1,
    previous_review_id: null,
    status: 'open',
    targets: [
      {
        artifact: 'test-case-ir.json',
        path: 'artifacts/test-case-ir.json',
        item_kind: 'test_case',
        content_hash: 'sha256:def',
        item_count: 1,
      },
    ],
    item_hashes: { 'TC-005': 'sha256:abc' },
    marks,
    changed_items: [],
    created_at: '2026-12-05T10:15:00Z',
    created_by: 'local:session',
    submitted_at: null,
    submitted_by: null,
    approved_at: null,
    approved_by: null,
    cancelled_at: null,
    cancel_reason: null,
    ...overrides,
  };
}

test('accepts a valid review record and rejects malformed ids/notes', () => {
  const record = validateReviewRecord(sampleReview());
  assert.equal(record.review_id, 'REV-cases-20261205T101500Z-1a2b');
  assert.throws(() => validateReviewId('REV-../x'), ReviewError);
  assert.throws(
    () =>
      validateReviewRecord(
        sampleReview({ marks: [{ ...sampleReview().marks[0], note: '  ' }] }),
      ),
    (e) => e instanceof ReviewError && e.code === 'invalid_request',
  );
  assert.throws(
    () => validateReviewRecord(sampleReview({ status: 'done' })),
    ReviewError,
  );
});

test('review schema pins id/status/marks', () => {
  const schema = JSON.parse(
    readFileSync(repoPath('schemas/review-record.schema.json'), 'utf8'),
  ) as Record<string, any>;
  assert.equal(schema.$id, 'review-record.schema.json');
  for (const key of [
    'review_id',
    'stage',
    'status',
    'targets',
    'item_hashes',
    'marks',
  ]) {
    assert.ok(schema.required.includes(key), key);
  }
});

test('reviewPath rejects traversal ids', () => {
  assert.throws(() => reviewPath('/tmp/run', '../escape'), ReviewError);
});
