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
