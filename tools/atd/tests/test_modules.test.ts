import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildModulePlan, groupTestPoints } from '../modules.js';

test('groups by module and preserves order', () => {
  const points = [
    { id: 'TP-1', module: 'order' },
    { id: 'TP-2', module: 'payment' },
    { id: 'TP-3', module: 'order' },
  ];
  assert.deepEqual(groupTestPoints(points), {
    order: ['TP-1', 'TP-3'],
    payment: ['TP-2'],
  });
});

test('missing module is unassigned', () => {
  const points = [{ id: 'TP-1' }, { module: 'order' }];
  assert.deepEqual(groupTestPoints(points), { unassigned: ['TP-1'] });
});

test('malicious module is sanitized', () => {
  const groups = groupTestPoints([{ id: 'TP-1', module: '../../etc' }]);
  assert.deepEqual(groups, { etc: ['TP-1'] });
  assert.ok(Object.keys(groups).every((module) => !module.includes('..')));
});

test('empty input', () => {
  assert.deepEqual(groupTestPoints([]), {});
});

test('module plan has case id prefix', () => {
  const plan = buildModulePlan([
    { id: 'TP-1', module: 'order' },
    { id: 'TP-2', module: 'order' },
  ]);
  assert.deepEqual(plan.modules['order'].test_point_ids, ['TP-1', 'TP-2']);
  assert.equal(plan.modules['order'].case_id_prefix, 'TC-ORDER-');
});
