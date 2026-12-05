import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

const WORKFLOW = () =>
  readFileSync(
    repoPath('packaging', 'dsh', 'workflows', 'design.workflow.js'),
    'utf8',
  );

test('A4.5 and A6 planning are folded into A5', () => {
  const text = WORKFLOW();
  assert.ok(!text.includes("phase('A4.5"));
  assert.ok(!text.includes("'A6-plan'"));
  assert.ok(text.includes('atd_derive_obligations'));
  assert.ok(text.includes('atd_group_modules'));
  assert.ok(
    text.includes(
      'const cap = Math.max(1, Math.min(maxParallel, Number(a5.max_parallel) || maxParallel))',
    ),
  );
});

test('omission hunt derivation starts after A7 and overlaps module case design', () => {
  const text = WORKFLOW();
  const pass1Index = text.indexOf("ask('A8-pass1'");
  const loopIndex = text.indexOf('for (const batch of chunk(');
  const awaitIndex = text.indexOf('await pass1Promise');
  assert.ok(pass1Index > -1 && pass1Index < loopIndex);
  assert.ok(awaitIndex > loopIndex);
  assert.ok(!text.slice(pass1Index, loopIndex).includes('atd_review_obligations'));
  const mergeSection = text.slice(text.indexOf("phase('A6 合并')"));
  assert.ok(mergeSection.includes('atd_merge_risk_obligations'));
  assert.ok(mergeSection.includes('atd_review_obligations'));
});

test('A3 strategy and A4 modeling share one agent round trip', () => {
  const text = WORKFLOW();
  assert.ok(!text.includes("phase('A4 测试建模')"));
  assert.ok(!text.includes("ask('A4',"));
  assert.ok(text.includes("ask('A3-A4'"));
  assert.ok(text.includes('atd_select_methods'));
  assert.ok(text.includes('test-model-ir.json'));
});

test('A5 is sharded and merged deterministically', () => {
  const text = WORKFLOW();
  assert.ok(text.includes('atd_partition_obligations'));
  assert.ok(text.includes('atd_merge_test_points'));
  assert.ok(text.includes('artifacts/test-points/'));
  assert.ok(text.includes("ask('A5-plan'"));
  assert.ok(text.includes("ask('A5-merge'"));
});

test('A6 fans out by test-point chunks with unique case prefixes', () => {
  const text = WORKFLOW();
  assert.ok(text.includes('atd_partition_test_points'));
  assert.ok(text.includes('artifacts/cases/'));
  assert.ok(text.includes('case_id_prefix'));
  assert.ok(!text.includes("ask('A6-plan'"));
  assert.ok(text.includes('chunks'));
});
