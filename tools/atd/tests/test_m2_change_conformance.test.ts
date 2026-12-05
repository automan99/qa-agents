import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { compare_baselines, publish_baseline } from '../baseline.js';
import { build_change_set } from '../change_set.js';
import { diffDocuments } from '../doc_diff.js';
import { check_gate } from '../gate.js';
import { propagateImpact } from '../impact.js';
import { merge_incremental_cases } from '../incremental_merge.js';
import { tempDir } from './helpers.js';

type Case = Record<string, unknown>;

function baselineCases(): Case[] {
  return [
    {
      case_id: 'TC-1',
      title: 'minimum 100 rejected',
      change_status: 'UNCHANGED',
      source_refs: [{ document: 'PRD-1@v1#1' }],
    },
    {
      case_id: 'TC-2',
      title: 'minimum 100 accepted',
      change_status: 'UNCHANGED',
      source_refs: [{ document: 'PRD-1@v1#1' }],
    },
    {
      case_id: 'TC-3',
      title: 'obsolete rule',
      change_status: 'UNCHANGED',
      source_refs: [{ document: 'PRD-1@v1#2' }],
    },
    {
      case_id: 'TC-4',
      title: 'cancel before payment',
      change_status: 'UNCHANGED',
      source_refs: [{ document: 'PRD-1@v1#3' }],
    },
  ];
}

function changedCases(): Case[] {
  return [
    {
      case_id: 'TC-1',
      title: 'minimum 200 rejected',
      change_status: 'MODIFIED',
      source_refs: [{ document: 'PRD-1@v2#1' }],
    },
    {
      case_id: 'TC-2',
      title: 'minimum 200 accepted',
      change_status: 'MODIFIED',
      source_refs: [{ document: 'PRD-1@v2#1' }],
    },
    { case_id: 'TC-3', change_status: 'OBSOLETE' },
    {
      case_id: 'TC-5',
      title: 'VIP exemption',
      change_status: 'ADDED',
      source_refs: [{ document: 'PRD-1@v2#1' }],
    },
  ];
}

test('document diff detects rule change', () => {
  const diff = diffDocuments('# Minimum\nminimum 100', '# Minimum\nminimum 200');
  assert.equal(diff.changes[0]['change_type'], 'MODIFY');
  assert.equal(diff.identical, false);
});

test('incremental merge preserves unaffected cases', () => {
  const [merged, errors] = merge_incremental_cases(
    baselineCases(),
    changedCases(),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    merged.map((item) => item['case_id']),
    ['TC-1', 'TC-2', 'TC-3', 'TC-4', 'TC-5'],
  );
  assert.equal(merged[0]['title'], 'minimum 200 rejected');
  assert.equal(merged[2]['change_status'], 'OBSOLETE');
  assert.equal(merged[2]['title'], 'obsolete rule');
  assert.deepEqual(merged[3], baselineCases()[3]);
  assert.equal(merged[4]['title'], 'VIP exemption');
});

test('impact and change set', () => {
  const traceability = {
    edges: [
      { from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' },
      { from: 'TC-1', to: 'TP-1', relation: 'VALIDATED_BY' },
    ],
  };
  const assets = {
    test_point_ir: { test_points: [{ id: 'TP-1', module: 'order' }] },
    test_case_ir: {
      test_cases: [
        { case_id: 'TC-1', module: 'order' },
        { case_id: 'TC-2', module: 'order' },
      ],
    },
  };
  const impact = propagateImpact(
    {
      changes: [
        { change_id: 'CHG-1', entity_id: 'BR-1', change_type: 'MODIFY' },
      ],
    },
    traceability,
    assets,
  );
  assert.deepEqual(
    (impact['affected_assets'] as Case[]).map((item) => item['asset_id']),
    ['TP-1', 'TC-1'],
  );

  const base: Record<string, Case> = {};
  for (const item of baselineCases()) base[String(item['case_id'])] = item;
  const [merged] = merge_incremental_cases(baselineCases(), changedCases());
  const candidate: Record<string, Case> = {};
  for (const item of merged) candidate[String(item['case_id'])] = item;
  const changeSet = build_change_set(base, candidate, impact);
  const actions: Record<string, string> = {};
  for (const item of changeSet['changes'] as Case[]) {
    actions[String(item['asset_id'])] = String(item['action']);
  }
  assert.equal(actions['TC-1'], 'MODIFIED');
  assert.equal(actions['TC-2'], 'MODIFIED');
  assert.equal(actions['TC-3'], 'OBSOLETE');
  assert.equal(actions['TC-4'], 'UNCHANGED');
  assert.equal(actions['TC-5'], 'ADDED');
});

test('regression gate and baseline', async (t) => {
  const report = {
    verdict: 'pass',
    review_status: 'COMPLETE',
    unaffected_assets_verified: true,
    regressions: [],
  };
  assert.equal(
    check_gate('C-G4', {
      unaffected_verification: { verification_status: 'pass' },
      regression_report: report,
    })['status'],
    'pass',
  );

  const tmp = await tempDir(t);
  const root = tmp.path;
  const oldRun = join(root, 'old-run');
  const newRun = join(root, 'new-run');
  for (const run of [oldRun, newRun]) {
    mkdirSync(join(run, 'artifacts'), { recursive: true });
  }
  writeFileSync(
    join(oldRun, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      test_cases: baselineCases(),
    }),
    'utf8',
  );
  const [merged] = merge_incremental_cases(baselineCases(), changedCases());
  writeFileSync(
    join(newRun, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({ artifact_type: 'test_case_ir', test_cases: merged }),
    'utf8',
  );
  const oldBaseline = publish_baseline(oldRun, join(root, 'baseline-v1'));
  const newBaseline = publish_baseline(newRun, join(root, 'baseline-v2'));
  const comparison = compare_baselines(oldBaseline, newBaseline);
  assert.deepEqual(comparison['unchanged'], []);
  assert.deepEqual(comparison['modified'], ['artifacts/test-case-ir.json']);
});
