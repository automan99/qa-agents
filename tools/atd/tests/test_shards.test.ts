import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  partitionObligations,
  partitionTestPoints,
  shardCasePrefix,
} from '../shards.js';

test('partitions obligations deterministically and completely', () => {
  const obligations = ['O5', 'O1', 'O3', 'O2', 'O4'].map((id) => ({
    obligation_id: id,
    source_refs: [{ requirement_id: 'REQ-1' }],
  }));
  const first = partitionObligations(obligations, 2);
  const second = partitionObligations(obligations, 2);
  assert.deepEqual(first, second);
  assert.equal(first.length, 2);
  assert.deepEqual(
    first.flatMap((shard) => shard.ids).sort(),
    ['O1', 'O2', 'O3', 'O4', 'O5'],
  );
  assert.equal(new Set(first.flatMap((shard) => shard.ids)).size, 5);
});

test('one shard when maxShards is 1 or input is small', () => {
  assert.equal(partitionObligations([{ obligation_id: 'O1' }], 4).length, 1);
  assert.deepEqual(partitionObligations([], 4), []);
});

test('partitions test points by module chunk with unique prefixes', () => {
  const points = Array.from({ length: 25 }, (_, index) => ({
    id: `TP-${index + 1}`,
    module: index < 12 ? 'order' : 'auth',
  }));
  const shards = partitionTestPoints(points, 4, 10);
  assert.equal(shards.flatMap((shard) => shard.ids).length, 25);
  assert.equal(
    new Set(shards.flatMap((shard) => shard.ids)).size,
    25,
  );
  const prefixes = shards.map((shard) => shard.case_id_prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
  assert.equal(shardCasePrefix('order', 1), 'TC-ORDER-01-');
  assert.equal(shardCasePrefix('order', 2), 'TC-ORDER-02-');
});

test('empty test points produce no shards', () => {
  assert.deepEqual(partitionTestPoints([], 4, 10), []);
});
