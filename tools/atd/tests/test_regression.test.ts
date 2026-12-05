import assert from 'node:assert/strict';
import test from 'node:test';

import { verifyUnaffected } from '../regression.js';

type Obj = Record<string, any>;

test('passes when only changed cases differ', () => {
  const baseline: Obj[] = [
    { case_id: 'TC-1', title: 'old' },
    { case_id: 'TC-2', title: 'same' },
  ];
  const merged: Obj[] = [
    { case_id: 'TC-1', title: 'new' },
    { case_id: 'TC-2', title: 'same' },
  ];
  const changeSet = {
    changes: [
      { asset_id: 'TC-1', action: 'MODIFIED' },
      { asset_id: 'TC-2', action: 'UNCHANGED' },
    ],
  };
  const result = verifyUnaffected(baseline, merged, changeSet);
  assert.equal(result['status'], 'pass');
  assert.deepEqual(result['checked'], ['TC-2']);
});

test('fails when unaffected case changed', () => {
  const baseline: Obj[] = [
    { case_id: 'TC-1', title: 'old' },
    { case_id: 'TC-2', title: 'same' },
  ];
  const merged: Obj[] = [
    { case_id: 'TC-1', title: 'new' },
    { case_id: 'TC-2', title: 'tampered' },
  ];
  const changeSet = {
    changes: [
      { asset_id: 'TC-1', action: 'MODIFIED' },
      { asset_id: 'TC-2', action: 'UNCHANGED' },
    ],
  };
  const result = verifyUnaffected(baseline, merged, changeSet);
  assert.equal(result['status'], 'fail');
  assert.equal(result['unexpected'][0]['case_id'], 'TC-2');
});

test('fails when unaffected case missing', () => {
  const result = verifyUnaffected(
    [{ case_id: 'TC-2', title: 'same' }],
    [],
    { changes: [{ asset_id: 'TC-2', action: 'UNCHANGED' }] },
  );
  assert.equal(result['status'], 'fail');
});
