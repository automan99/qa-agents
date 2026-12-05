import assert from 'node:assert/strict';
import { test } from 'node:test';

import { propagateImpact } from '../impact.js';

type JsonObject = Record<string, unknown>;

function assets(): JsonObject {
  return {
    test_point_ir: {
      test_points: [
        { id: 'TP-1', module: 'order' },
        { id: 'TP-2', module: 'payment' },
      ],
    },
    test_case_ir: {
      test_cases: [
        { case_id: 'TC-1', module: 'order' },
        { case_id: 'TC-2', module: 'payment' },
      ],
    },
  };
}

function traceability(edges: JsonObject[]): JsonObject {
  return { nodes: [], edges };
}

function change(entityId = 'BR-1', changeType = 'MODIFY'): JsonObject {
  return {
    changes: [
      {
        change_id: 'CHG-1',
        entity_id: entityId,
        change_type: changeType,
      },
    ],
  };
}

function affectedById(result: JsonObject): Record<string, JsonObject> {
  const items = result['affected_assets'] as JsonObject[];
  return Object.fromEntries(items.map((item) => [String(item['asset_id']), item]));
}

test('propagates rule to point to case', () => {
  const edges = [
    { from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' },
    { from: 'TC-1', to: 'TP-1', relation: 'VALIDATED_BY' },
  ];
  const result = propagateImpact(change(), traceability(edges), assets());
  const affected = affectedById(result);
  assert.ok('TP-1' in affected);
  assert.ok('TC-1' in affected);
  assert.equal(affected['TP-1']['impact_level'], 'HIGH');
  assert.equal(affected['TC-1']['impact_level'], 'MEDIUM');
  assert.deepEqual(affected['TC-1']['path'], ['BR-1', 'TP-1', 'TC-1']);
});

test('stops at module boundary', () => {
  const edges = [
    { from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' },
    { from: 'TC-2', to: 'TP-1', relation: 'VALIDATED_BY' },
  ];
  const result = propagateImpact(change(), traceability(edges), assets());
  const affected = new Set(
    (result['affected_assets'] as JsonObject[]).map((item) =>
      String(item['asset_id']),
    ),
  );
  assert.ok(affected.has('TP-1'));
  assert.ok(!affected.has('TC-2'));
});

test('respects max depth', () => {
  const edges = [
    { from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' },
    { from: 'TC-1', to: 'TP-1', relation: 'VALIDATED_BY' },
  ];
  const result = propagateImpact(change(), traceability(edges), assets(), 1);
  const affected = new Set(
    (result['affected_assets'] as JsonObject[]).map((item) =>
      String(item['asset_id']),
    ),
  );
  assert.deepEqual(affected, new Set(['TP-1']));
});

test('delete marks dependents obsolete', () => {
  const edges = [{ from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' }];
  const result = propagateImpact(
    change('BR-1', 'DELETE'),
    traceability(edges),
    assets(),
  );
  const affected = affectedById(result);
  assert.equal(affected['TP-1']['impact_type'], 'OBSOLETE');
});

test('add marks dependents add required', () => {
  const edges = [{ from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' }];
  const result = propagateImpact(
    change('BR-1', 'ADD'),
    traceability(edges),
    assets(),
  );
  const affected = affectedById(result);
  assert.equal(affected['TP-1']['impact_type'], 'ADD_REQUIRED');
});
