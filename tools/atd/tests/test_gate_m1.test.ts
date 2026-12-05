import assert from 'node:assert/strict';
import test from 'node:test';

import { checkGate } from '../gate.js';

type Obj = Record<string, any>;

function strategy(overrides: Obj = {}): Obj {
  const data: Obj = {
    strategy_id: 'STR-1',
    scope: { in_scope: ['order'], out_of_scope: [] },
    objectives: ['verify minimum amount'],
    risk_level: 'HIGH',
    test_dimensions: ['functional'],
    methods: [
      {
        name: 'boundary-value',
        rationale: 'numeric minimum 200',
        risks_covered: ['REQ-1'],
      },
    ],
    coverage_targets: { requirements: '100%' },
    key_scenarios: ['199.99 rejected'],
    inapplicable_methods: [],
    pending_items: [],
  };
  return { ...data, ...overrides };
}

test('G2 passes complete strategy', () => {
  const result = checkGate('G2', { strategy_ir: strategy() });
  assert.equal(result['status'], 'pass');
});

test('G2 blocks method without rationale', () => {
  const data = strategy({
    methods: [{ name: 'boundary-value', rationale: '', risks_covered: [] }],
  });
  const result = checkGate('G2', { strategy_ir: data });
  assert.equal(result['status'], 'fail');
  assert.ok(result['blockers'].some((item: string) => item.includes('rationale')));
});

test('G2 blocks missing scope', () => {
  const data = strategy({ scope: { in_scope: [], out_of_scope: [] } });
  const result = checkGate('G2', { strategy_ir: data });
  assert.equal(result['status'], 'fail');
});

test('G3 blocks p0 requirement without test point', () => {
  const artifacts = {
    requirement_ir: { requirements: [{ id: 'REQ-1', priority: 'P0' }] },
    test_point_ir: { test_points: [] },
  };
  const result = checkGate('G3', artifacts);
  assert.equal(result['status'], 'fail');
  assert.ok(
    result['blockers'].some((item: string) => item.includes('没有测试点')),
  );
});

test('G3 blocks numeric boundary without boundary point', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [
        {
          id: 'REQ-1',
          priority: 'P1',
          boundaries: [{ field: 'amount', min: 200 }],
        },
      ],
    },
    test_point_ir: {
      test_points: [
        { id: 'TP-1', requirement_ids: ['REQ-1'], category: 'positive' },
      ],
    },
  };
  const result = checkGate('G3', artifacts);
  assert.equal(result['status'], 'fail');
  assert.ok(result['blockers'].some((item: string) => item.includes('边界')));
});

test('G3 blocks role without permission point', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [{ id: 'REQ-1', priority: 'P1', roles: ['普通用户'] }],
    },
    test_point_ir: {
      test_points: [
        { id: 'TP-1', requirement_ids: ['REQ-1'], category: 'positive' },
      ],
    },
  };
  const result = checkGate('G3', artifacts);
  assert.equal(result['status'], 'fail');
  assert.ok(result['blockers'].some((item: string) => item.includes('权限')));
});

test('G3 passes covered boundary and role', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [
        {
          id: 'REQ-1',
          priority: 'P0',
          boundaries: [{ field: 'amount', min: 200 }],
          roles: ['普通用户'],
        },
      ],
    },
    test_point_ir: {
      test_points: [
        { id: 'TP-1', requirement_ids: ['REQ-1'], category: 'boundary' },
        { id: 'TP-2', requirement_ids: ['REQ-1'], category: 'permission' },
      ],
    },
  };
  const result = checkGate('G3', artifacts);
  assert.equal(result['status'], 'pass');
});
