import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeIncrementalCases } from '../incremental_merge.js';

type Obj = Record<string, any>;

test('modified keeps id and unaffected stays unchanged', () => {
  const baseline: Obj[] = [
    { case_id: 'TC-1', title: 'old1', change_status: 'UNCHANGED' },
    { case_id: 'TC-2', title: 'old2', change_status: 'UNCHANGED' },
  ];
  const changed: Obj[] = [
    { case_id: 'TC-1', title: 'new1', change_status: 'MODIFIED' },
    { case_id: 'TC-3', title: 'new3', change_status: 'ADDED' },
  ];
  const [merged, errors] = mergeIncrementalCases(baseline, changed);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    merged.map((item) => item['case_id']),
    ['TC-1', 'TC-2', 'TC-3'],
  );
  assert.equal(merged[0]['title'], 'new1');
  assert.equal(merged[1]['title'], 'old2');
  assert.equal(merged[2]['title'], 'new3');
});

test('modified case must exist in baseline', () => {
  const [merged, errors] = mergeIncrementalCases(
    [{ case_id: 'TC-1' }],
    [{ case_id: 'TC-9', change_status: 'MODIFIED' }],
  );
  assert.deepEqual(
    merged.map((item) => item['case_id']),
    ['TC-1'],
  );
  assert.ok(errors.some((error) => error.includes('TC-9')));
});

test('duplicate changed case is reported', () => {
  const [, errors] = mergeIncrementalCases(
    [{ case_id: 'TC-1' }],
    [
      { case_id: 'TC-1', change_status: 'MODIFIED' },
      { case_id: 'TC-1', change_status: 'MODIFIED' },
    ],
  );
  assert.ok(errors.some((error) => error.includes('重复')));
});

test('obsolete case is preserved and marked', () => {
  const baseline: Obj[] = [
    { case_id: 'TC-1', title: 'old', source_refs: ['X'] },
  ];
  const changed: Obj[] = [{ case_id: 'TC-1', change_status: 'OBSOLETE' }];
  const [merged, errors] = mergeIncrementalCases(baseline, changed);
  assert.deepEqual(errors, []);
  assert.equal(merged[0]['title'], 'old');
  assert.equal(merged[0]['change_status'], 'OBSOLETE');
});
