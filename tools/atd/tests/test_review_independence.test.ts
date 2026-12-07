import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';

import {
  computeIntentHash,
  mergeReviewerObligations,
  sanitizeReviewInput,
} from '../coverage.js';
import { repoPath, tempDir } from './helpers.js';

type Obj = Record<string, any>;

const CATALOG = repoPath('coverage', 'catalog.yaml');

function catalogLedger(): Obj {
  return {
    obligations: [
      {
        obligation_id: 'COB-CAT-1',
        origin: 'catalog',
        family: 'boundary',
        dimension_id: 'BVA',
        coverage_item: 'min',
        target: { type: 'requirement', id: 'REQ-1' },
        risk_level: 'HIGH',
        required_evidence: [{ field: 'boundary_value', match: 'equals' }],
        expected_values: { boundary_value: 200 },
        source_refs: [{ document: 'PRD-1' }],
        status: 'point_covered',
        covered_by: { test_point_ids: ['TP-1'], test_case_ids: [] },
        disposition: null,
      },
    ],
    summary: {},
    gaps: [],
  };
}

function artifactTypeFor(name: string): string {
  return name.replace(/\.json$/, '').replace(/-/g, '_');
}

test('review input excludes design outputs', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  for (const name of [
    'requirement-ir.json',
    'business-rule-ir.json',
    'strategy-ir.json',
    'test-model-ir.json',
    'risk-ir.json',
    'test-point-ir.json',
    'test-case-ir.json',
    'coverage-obligation-ir.json',
  ]) {
    writeFileSync(
      join(run, 'artifacts', name),
      JSON.stringify({ artifact_type: artifactTypeFor(name) }),
      'utf8',
    );
  }
  const out = join(temp.path, 'review-input');
  const manifest = sanitizeReviewInput(run, out, CATALOG);
  const names = new Set(
    manifest['files'].map((item: Obj) => basename(item['path'])),
  );
  assert.ok(names.has('requirement-ir.json'));
  assert.ok(!names.has('test-point-ir.json'));
  assert.ok(!names.has('test-case-ir.json'));
  assert.ok(!names.has('coverage-obligation-ir.json'));
  assert.equal(existsSync(join(out, 'manifest.json')), true);
});

test('manifest records hashes and exclusions', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({ artifact_type: 'requirement_ir' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({ artifact_type: 'test_case_ir' }),
    'utf8',
  );
  const out = join(temp.path, 'review-input');
  const manifest = sanitizeReviewInput(run, out, CATALOG);
  assert.ok(manifest['files'].length > 0);
  assert.ok(
    manifest['files'].every((item: Obj) =>
      String(item['sha256']).startsWith('sha256:'),
    ),
  );
  const excluded = new Set(
    manifest['excluded_files'].map((item: Obj) => item['path']),
  );
  assert.ok(excluded.has('test-case-ir.json'));
  assert.ok(manifest['excluded'].includes('test_case_ir'));
});

test('missing catalog fails closed', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  assert.throws(
    () =>
      sanitizeReviewInput(
        run,
        join(temp.path, 'review-input'),
        join(temp.path, 'missing-catalog.yaml'),
      ),
    { name: 'ValueError' },
  );
});

test('output directory is recreated clean', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  const out = join(run, 'review-input');
  mkdirSync(join(out, 'artifacts'), { recursive: true });
  const stale = join(out, 'artifacts', 'test-case-ir.json');
  writeFileSync(stale, '{}', 'utf8');
  sanitizeReviewInput(run, out, CATALOG);
  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(join(out, 'artifacts', 'test-case-ir.json')), false);
});

test('refuses existing output outside run', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  const outside = join(temp.path, 'outside');
  mkdirSync(outside);
  const keep = join(outside, 'important.txt');
  writeFileSync(keep, 'keep', 'utf8');
  assert.throws(() => sanitizeReviewInput(run, outside, CATALOG), {
    name: 'ValueError',
  });
  const { readFileSync } = await import('node:fs');
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
});

test('merge adds uncovered reviewer obligation', () => {
  const review = {
    obligations: [
      {
        obligation_id: 'COB-REV-1',
        family: 'boundary',
        coverage_item: 'max',
        target: { type: 'requirement', id: 'REQ-2' },
        risk_level: 'MEDIUM',
        required_evidence: [{ field: 'boundary_value', match: 'present' }],
        source_refs: [{ document: 'review' }],
        rationale: 'missed boundary',
      },
    ],
  };
  const merged = mergeReviewerObligations(catalogLedger(), review);
  const rows: Record<string, Obj> = {};
  for (const row of merged['obligations']) rows[row['reviewer_obligation_id']] = row;
  assert.equal(rows['COB-REV-1']['origin'], 'reviewer');
  assert.equal(rows['COB-REV-1']['status'], 'uncovered');
  assert.match(rows['COB-REV-1']['obligation_id'], /^COB-BOUNDARY-[0-9a-f]{12}$/);
  assert.equal(merged['summary']['uncovered'], 1);
  assert.equal(merged['summary']['point_covered'], 1);
});

test('id collision merges source_refs without overwrite', () => {
  const review = {
    obligations: [
      {
        obligation_id: 'COB-CAT-1',
        family: 'boundary',
        coverage_item: 'min',
        target: { type: 'requirement', id: 'REQ-1' },
        risk_level: 'LOW',
        required_evidence: [],
        source_refs: [
          { document: 'PRD-1' },
          { document: 'review-note' },
        ],
        rationale: 'duplicate',
      },
    ],
  };
  const merged = mergeReviewerObligations(catalogLedger(), review);
  assert.equal(merged['obligations'].length, 1);
  const row = merged['obligations'][0];
  assert.equal(row['origin'], 'catalog');
  assert.equal(row['risk_level'], 'HIGH');
  assert.equal(row['status'], 'point_covered');
  assert.deepEqual(row['source_refs'], [
    { document: 'PRD-1' },
    { document: 'review-note' },
  ]);
});

test('merge does not mutate input ledger', () => {
  const original = catalogLedger();
  mergeReviewerObligations(original, {
    obligations: [
      {
        obligation_id: 'COB-REV-2',
        family: 'reviewer',
        coverage_item: 'omission',
        target: { type: 'requirement', id: 'REQ-3' },
        source_refs: [{ document: 'review' }],
      },
    ],
  });
  assert.equal(original['obligations'].length, 1);
});

test('merge skips empty target', () => {
  const merged = mergeReviewerObligations(catalogLedger(), {
    obligations: [
      {
        obligation_id: 'COB-REV-EMPTY',
        family: 'boundary',
        coverage_item: 'max',
        target: {},
        source_refs: [{ document: 'review' }],
      },
    ],
  });
  const ids = new Set(merged['obligations'].map((row: Obj) => row['obligation_id']));
  assert.ok(!ids.has('COB-REV-EMPTY'));
});

function caseData(overrides: Obj = {}): Obj {
  const data: Obj = {
    requirement_ids: ['REQ-1'],
    rule_ids: ['BR-1'],
    coverage_obligation_ids: ['COB-1'],
    test_data: [{ amount: 200, currency: 'USD' }],
    expected_results: ['accepted'],
    steps: ['submit'],
  };
  return { ...data, ...overrides };
}

test('rules delegates to canonical hash', async () => {
  const mod: any = await import('../rules.js');
  const data = caseData();
  assert.equal(mod.compute_case_intent_hash(data), computeIntentHash(data));
});

test('hash ignores dict key order', () => {
  const first = caseData({ test_data: [{ amount: 200, currency: 'USD' }] });
  const second = caseData({ test_data: [{ currency: 'USD', amount: 200 }] });
  assert.equal(computeIntentHash(first), computeIntentHash(second));
});

test('hash changes with intent', () => {
  assert.notEqual(
    computeIntentHash(caseData()),
    computeIntentHash(caseData({ expected_results: ['rejected'] })),
  );
});
