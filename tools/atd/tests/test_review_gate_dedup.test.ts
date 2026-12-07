import assert from 'node:assert/strict';
import { test } from 'node:test';

import { check_gate } from '../gate.js';
import { sealArtifact } from '../lifecycle.js';

type Obj = Record<string, any>;

const REVIEWER_OBLIGATION_ID = 'COB-REV-1';

function obligation(overrides: Obj = {}): Obj {
  return {
    obligation_id: REVIEWER_OBLIGATION_ID,
    origin: 'reviewer',
    family: 'boundary',
    coverage_item: 'max',
    target: { type: 'requirement', id: 'REQ-1' },
    risk_level: 'LOW',
    status: 'pending',
    required_evidence: [],
    source_refs: [],
    ...overrides,
  };
}

function reviewRow(): Obj {
  return {
    obligation_id: REVIEWER_OBLIGATION_ID,
    canonical_key: 'boundary|REQ-1|max',
    reviewer_obligation_id: REVIEWER_OBLIGATION_ID,
  };
}

/**
 * 复现 RUN-20261207-132040：评审产物行与台账义务指向同一 obligation_id
 * 时，G4 曾各报一条“评审员义务未处置”，且合并行还会与覆盖状态类别重复。
 */
function fixture(
  ledgerObligation: Obj = obligation(),
  rows: Obj[] = [reviewRow()],
): Obj {
  const ledger: Obj = {
    artifact_type: 'coverage_obligation_ir',
    obligations: [ledgerObligation],
    summary: {},
    gaps: [],
  };
  sealArtifact(ledger);
  return {
    coverage_obligation_ir: ledger,
    review_obligations: {
      artifact_type: 'review_obligations',
      obligations: rows,
      merged_at: '2026-12-05T00:00:00Z',
      merge_audit: 'review_obligations_merged',
    },
  };
}

test('g4 emits one blocker per undisposed reviewer obligation', () => {
  const result = check_gate('G4', fixture());
  const hits = (result['blockers'] as string[]).filter((blocker) =>
    blocker.includes(REVIEWER_OBLIGATION_ID),
  );
  assert.equal(hits.length, 1);
  assert.ok(hits[0].includes('评审员义务未处置'));
  assert.ok(!hits[0].includes('未合并入台账'));
});

test('g4 still blocks reviewer obligation missing from ledger', () => {
  const data = fixture();
  const ledger = data['coverage_obligation_ir'] as Obj;
  ledger['obligations'] = [];
  sealArtifact(ledger);
  const hits = (check_gate('G4', data)['blockers'] as string[]).filter(
    (blocker) => blocker.includes(REVIEWER_OBLIGATION_ID),
  );
  assert.equal(hits.length, 1);
  assert.ok(hits[0].includes('未合并入台账'));
});

test('g4 counts a merged reviewer row once when its ID points at a pending catalog row', () => {
  const data = fixture(
    obligation({ origin: 'catalog', status: 'pending', risk_level: 'HIGH' }),
  );
  const hits = (check_gate('G4', data)['blockers'] as string[]).filter(
    (blocker) => blocker.includes(REVIEWER_OBLIGATION_ID),
  );
  assert.equal(hits.length, 1);
  assert.ok(hits[0].includes('pending'));
  assert.ok(!hits[0].includes('评审员义务未处置'));
});

test('g4 folds an uncovered reviewer row into the uncovered reason once', () => {
  const data = fixture(obligation({ status: 'uncovered' }));
  const hits = (check_gate('G4', data)['blockers'] as string[]).filter(
    (blocker) => blocker.includes(REVIEWER_OBLIGATION_ID),
  );
  assert.equal(hits.length, 1);
  assert.ok(hits[0].includes('义务仍未覆盖'));
});
