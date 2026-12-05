import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { readEvents } from '../audit.js';
import { loadJson, utcNow, writeJsonAtomic } from '../common.js';
import {
  ReviewError,
  cancelReview,
  checkReview,
  getReview,
  listReviews,
  markReviewItem,
  openReview,
  reopenReview,
  reviewPath,
  semanticItemHash,
  submitReview,
  unmarkReviewItem,
  validateReviewId,
  validateReviewRecord,
} from '../hitl.js';
import { initRun } from '../init_run.js';
import { recordGate } from '../run_state.js';
import { repoPath, runCli, tempDir } from './helpers.js';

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

/* ------------------------------------------------------------------ */
/* Task 3: 打开/读取/列出评审与产物哈希                                  */
/* ------------------------------------------------------------------ */

async function hitlRun(
  t: { after: (fn: () => void) => void },
  dag: 'first-design' | 'change' = 'first-design',
  hitl = { requirement: false, strategy: false, test_points: false, cases: true },
): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc], dag);
  const run = loadJson(join(runDir, 'run.json'));
  run.hitl = { ...hitl, source: 'project', config_version: 1, snapshot_at: utcNow() };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}

function writeTestCases(
  runDir: string,
  cases: Array<Record<string, unknown>>,
): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'test-case-ir.json'), {
    artifact_type: 'test_case_ir',
    schema_version: '2.0',
    test_cases: cases,
  });
}

function writeRequirementArtifacts(runDir: string): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'requirement-ir.json'), {
    artifact_type: 'requirement_ir',
    requirements: [{ id: 'R-1', text: 'a' }],
  });
  writeJsonAtomic(join(runDir, 'artifacts', 'business-rule-ir.json'), {
    artifact_type: 'business_rule_ir',
    rules: [{ id: 'BR-1' }],
  });
}

function runPhase(runDir: string, phase: string): string | undefined {
  return (loadJson(join(runDir, 'run.json')).phases as any)?.[phase]?.status;
}

function lastEvent(runDir: string): Record<string, any> {
  const events = readEvents(runDir);
  return events[events.length - 1];
}

async function openCasesReview(
  t: { after: (fn: () => void) => void },
): Promise<{ runDir: string; id: string }> {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A' },
    { case_id: 'TC-002', title: 'B' },
  ]);
  recordGate(runDir, 'G4', 'pass');
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  return { runDir, id };
}

test('openReview creates round 1, hashes targets, and marks phase awaiting_review', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A' },
    { case_id: 'TC-002', title: 'B' },
  ]);
  recordGate(runDir, 'G4', 'pass');
  const { review, created } = openReview(runDir, { stage: 'cases' });
  assert.equal(created, true);
  assert.equal(review.round, 1);
  assert.equal(review.status, 'open');
  assert.deepEqual(Object.keys(review.item_hashes).sort(), ['TC-001', 'TC-002']);
  assert.equal(runPhase(runDir, 'A8'), 'awaiting_review');
  assert.equal(lastEvent(runDir).event, 'review_opened');
});

test('openReview is idempotent and requires reopen when artifact changed', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const first = openReview(runDir, { stage: 'cases' }).review;
  assert.equal(openReview(runDir, { stage: 'cases' }).review.review_id, first.review_id);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A changed' }]);
  assert.throws(
    () => openReview(runDir, { stage: 'cases' }),
    (e) => e instanceof ReviewError && e.code === 'reopen_required',
  );
});

test('openReview rejects disabled stages, failed gates, and another active review', async (t) => {
  const runDir = await hitlRun(t, 'first-design', {
    requirement: true,
    strategy: false,
    test_points: false,
    cases: true,
  });
  writeRequirementArtifacts(runDir);
  recordGate(runDir, 'G1', 'fail');
  assert.throws(
    () => openReview(runDir, { stage: 'requirement' }),
    (e: any) => e.code === 'gate_not_passed',
  );
  recordGate(runDir, 'G1', 'pass');
  openReview(runDir, { stage: 'requirement' });
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  assert.throws(
    () => openReview(runDir, { stage: 'cases' }),
    (e: any) => e.code === 'another_review_open',
  );
});

test('openReview rejects stages that are not applicable to the dag', async (t) => {
  const runDir = await hitlRun(t, 'change', {
    requirement: true,
    strategy: true,
    test_points: true,
    cases: true,
  });
  assert.throws(
    () => openReview(runDir, { stage: 'test_points' }),
    (e: any) => e.code === 'invalid_stage',
  );
  assert.throws(
    () => openReview(runDir, { stage: 'strategy' }),
    (e: any) => e.code === 'invalid_stage',
  );
});

test('item hash ignores bookkeeping fields', () => {
  assert.equal(
    semanticItemHash({ case_id: 'TC-1', title: 'A', version: 1, status: 'draft' }),
    semanticItemHash({
      case_id: 'TC-1',
      title: 'A',
      version: 9,
      status: 'active',
      change_status: 'modified',
    }),
  );
  assert.notEqual(
    semanticItemHash({ case_id: 'TC-1', title: 'A' }),
    semanticItemHash({ case_id: 'TC-1', title: 'B' }),
  );
});

test('listReviews skips corrupt review files without crashing', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  mkdirSync(join(runDir, 'reviews'), { recursive: true });
  writeFileSync(join(runDir, 'reviews', 'REV-bad.json'), '{bad json');
  const result = listReviews(runDir);
  assert.equal(result.items.length, 0);
  assert.match(result.errors[0], /REV-bad/);
});

test('getReview returns stale and active views', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  const byId = getReview(runDir, { id });
  assert.equal(byId.active, true);
  assert.equal(byId.stale, false);
  assert.equal(getReview(runDir, { stage: 'cases' }).review_id, id);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'changed' }]);
  assert.equal(getReview(runDir, { id }).stale, true);
  assert.throws(() => getReview(runDir, { id: 'REV-missing' }), (e: any) => e.code === 'unknown_review');
});


/* ------------------------------------------------------------------ */
/* Task 4: 标记、提交、取消与通知                                        */
/* ------------------------------------------------------------------ */

test('mark requires a non-empty note and a known item', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  assert.throws(
    () => markReviewItem(runDir, id, { itemId: 'TC-001', note: ' ' }),
    (e: any) => e.code === 'invalid_request',
  );
  assert.throws(
    () => markReviewItem(runDir, id, { itemId: 'TC-404', note: 'x' }),
    (e: any) => e.code === 'invalid_item',
  );
  const marked = markReviewItem(runDir, id, { itemId: 'TC-001', note: '步骤不清' });
  assert.equal(marked.marks.length, 1);
  assert.equal(marked.marks[0].artifact, 'test-case-ir.json');
  assert.equal(marked.marks[0].item_kind, 'test_case');
  const cleared = unmarkReviewItem(runDir, id, 'TC-001');
  assert.equal(cleared.marks.length, 0);
});

test('marking the same item twice updates it', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'first' });
  const again = markReviewItem(runDir, id, {
    itemId: 'TC-001',
    note: 'second',
    suggestion: 'fix',
  });
  assert.equal(again.marks.length, 1);
  assert.equal(again.marks[0].note, 'second');
  assert.equal(again.marks[0].suggestion, 'fix');
});

test('submit with no marks approves; repeat is rejected', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  const approved = submitReview(runDir, id, { by: 'local:console' });
  assert.equal(approved.review.status, 'approved');
  assert.equal(approved.review.approved_by, 'local:console');
  assert.equal(approved.notified, false);
  assert.throws(
    () => submitReview(runDir, id),
    (e: any) => e.code === 'already_submitted',
  );
});

test('submit with marks requests changes', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'x' });
  const submitted = submitReview(runDir, id);
  assert.equal(submitted.review.status, 'changes_requested');
  assert.equal(submitted.review.submitted_at !== null, true);
});

test('mark after submit is rejected', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  submitReview(runDir, id);
  assert.throws(
    () => markReviewItem(runDir, id, { itemId: 'TC-001', note: 'x' }),
    (e: any) => e.code === 'review_not_open',
  );
});

test('submit rejects a stale review', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'changed after open' }]);
  assert.throws(
    () => submitReview(runDir, id),
    (e: any) => e.code === 'review_stale',
  );
});

test('cancel only works on open/changes_requested', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  assert.equal(cancelReview(runDir, id, 'aborted').status, 'cancelled');
  assert.throws(
    () => cancelReview(runDir, id, 'twice'),
    (e: any) => e.code === 'invalid_request',
  );
});

/* ------------------------------------------------------------------ */
/* Task 5: 重开评审、评审判定与 update-phase 硬门禁                       */
/* ------------------------------------------------------------------ */

test('reopen carries unfixed problems, drops fixed ones, and allows declared fixes', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'fix A' });
  markReviewItem(runDir, id, { itemId: 'TC-002', note: 'fix B' });
  submitReview(runDir, id);
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A fixed' },
    { case_id: 'TC-002', title: 'B' },
  ]);
  const round2 = reopenReview(runDir, id, { items: ['TC-001'] });
  assert.equal(round2.round, 2);
  assert.equal(round2.previous_review_id, id);
  assert.equal(round2.status, 'open');
  assert.deepEqual(round2.marks.map((m) => m.item_id), ['TC-002']);
  assert.equal(round2.marks[0].carried_from, id);
  assert.equal(lastEvent(runDir).event, 'review_reopened');
});

test('reopen rejects unmarked changes and unchanged artifacts', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'fix A' });
  submitReview(runDir, id);
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A fixed' },
    { case_id: 'TC-002', title: 'B changed without mark' },
  ]);
  assert.throws(
    () => reopenReview(runDir, id),
    (e: any) => e.code === 'out_of_scope_change' && /TC-002/.test(e.message),
  );

  const runDir2 = await hitlRun(t, 'first-design');
  writeTestCases(runDir2, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir2, 'G4', 'pass');
  const id2 = openReview(runDir2, { stage: 'cases' }).review.review_id;
  markReviewItem(runDir2, id2, { itemId: 'TC-001', note: 'x' });
  submitReview(runDir2, id2);
  assert.throws(
    () => reopenReview(runDir2, id2),
    (e: any) => e.code === 'artifact_unchanged',
  );
});

test('checkReview reports required/pending/stale/approved', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  assert.equal(checkReview(runDir, 'cases').error, 'review_required');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  assert.equal(checkReview(runDir, 'cases').error, 'review_pending');
  submitReview(runDir, id);
  assert.equal(checkReview(runDir, 'cases').ok, true);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'changed' }]);
  assert.equal(checkReview(runDir, 'cases').error, 'review_stale');
});

test('update-phase passed is blocked without approval and allowed after', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const blocked = await runCli([
    'update-phase',
    '--run-dir',
    runDir,
    '--phase',
    'A8',
    '--status',
    'passed',
    '--json',
  ]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /review_required/);
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  submitReview(runDir, id);
  const ok = await runCli([
    'update-phase',
    '--run-dir',
    runDir,
    '--phase',
    'A8',
    '--status',
    'passed',
    '--json',
  ]);
  assert.equal(ok.status, 0, ok.stderr);
});

test('legacy runs and disabled stages skip review enforcement', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  const run = loadJson(join(runDir, 'run.json'));
  delete run.hitl;
  writeJsonAtomic(join(runDir, 'run.json'), run);
  const legacy = await runCli([
    'update-phase',
    '--run-dir',
    runDir,
    '--phase',
    'A8',
    '--status',
    'passed',
    '--json',
  ]);
  assert.equal(legacy.status, 0, legacy.stderr);

  const runDir2 = await hitlRun(t, 'first-design', {
    requirement: false,
    strategy: false,
    test_points: false,
    cases: false,
  });
  const disabled = await runCli([
    'update-phase',
    '--run-dir',
    runDir2,
    '--phase',
    'A8',
    '--status',
    'passed',
    '--json',
  ]);
  assert.equal(disabled.status, 0, disabled.stderr);
});

/* ------------------------------------------------------------------ */
/* F2: reopen/cancel 只能作用于 active 轮                                */
/* ------------------------------------------------------------------ */

test('reopen only targets the active round and has one winner', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'fix A' });
  submitReview(runDir, id);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A fixed' }]);

  const round2 = reopenReview(runDir, id, { items: ['TC-001'] });
  assert.equal(round2.round, 2);
  assert.throws(
    () => reopenReview(runDir, id, { items: ['TC-001'] }),
    (e: any) => e.code === 'review_not_active',
  );

  const sameStage = listReviews(runDir, { allRounds: true }).items.filter(
    (item) => item.stage === 'cases',
  );
  assert.equal(sameStage.length, 2);
  assert.equal(sameStage.filter((item) => item.status === 'open').length, 1);
});

test('cancel only targets the active round', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'fix A' });
  submitReview(runDir, id);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A fixed' }]);
  const round2 = reopenReview(runDir, id, { items: ['TC-001'] });

  assert.throws(
    () => cancelReview(runDir, id, 'old round'),
    (e: any) => e.code === 'review_not_active',
  );

  const cancelled = cancelReview(runDir, round2.review_id, 'abort');
  assert.equal(cancelled.status, 'cancelled');
});

/* ------------------------------------------------------------------ */
/* Item 4: mark/unmark 只能作用于 active 轮                              */
/* ------------------------------------------------------------------ */

test('mark and unmark reject a superseded open round', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'keep' });
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A' },
    { case_id: 'TC-002', title: 'B changed' },
  ]);
  const round2 = reopenReview(runDir, id, { items: ['TC-002'] });
  assert.equal(round2.round, 2);

  assert.throws(
    () => markReviewItem(runDir, id, { itemId: 'TC-002', note: 'x' }),
    (e: any) => e.code === 'review_not_active',
  );
  assert.throws(
    () => unmarkReviewItem(runDir, id, 'TC-001'),
    (e: any) => e.code === 'review_not_active',
  );

  const marked = markReviewItem(runDir, round2.review_id, {
    itemId: 'TC-002',
    note: 'x',
  });
  assert.ok(marked.marks.some((mark) => mark.item_id === 'TC-002'));
  const cleared = unmarkReviewItem(runDir, round2.review_id, 'TC-002');
  assert.ok(!cleared.marks.some((mark) => mark.item_id === 'TC-002'));
});
