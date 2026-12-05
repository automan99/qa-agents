import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeCaseIrs } from '../merge.js';

test('merges and preserves order', () => {
  const artifacts = [
    { test_cases: [{ case_id: 'TC-1' }, { case_id: 'TC-2' }] },
    { test_cases: [{ case_id: 'TC-3' }] },
  ];
  const [merged, errors] = mergeCaseIrs(artifacts);
  assert.deepEqual(
    merged['test_cases'].map((item: Record<string, any>) => item['case_id']),
    ['TC-1', 'TC-2', 'TC-3'],
  );
  assert.deepEqual(errors, []);
});

test('duplicate case id is reported and first wins', () => {
  const artifacts = [
    { test_cases: [{ case_id: 'TC-1', title: 'first' }] },
    { test_cases: [{ case_id: 'TC-1', title: 'second' }] },
  ];
  const [merged, errors] = mergeCaseIrs(artifacts);
  assert.equal(merged['test_cases'].length, 1);
  assert.equal(merged['test_cases'][0]['title'], 'first');
  assert.ok(errors.some((error) => error.includes('重复')));
});

test('missing case id is reported', () => {
  const [merged, errors] = mergeCaseIrs([{ test_cases: [{ title: 'no id' }] }]);
  assert.deepEqual(merged['test_cases'], []);
  assert.ok(errors.some((error) => error.includes('case_id')));
});
