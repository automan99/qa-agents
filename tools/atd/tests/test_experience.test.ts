import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { stringify as yamlStringify } from 'yaml';

import { loadExperience, selectExperience } from '../experience.js';
import { tempDir } from './helpers.js';

function experience(
  experienceId: string,
  applicability: string[],
  status = 'active',
): Record<string, unknown> {
  return {
    id: experienceId,
    type: 'defect_pattern',
    content: 'Boundary changes cause stale cases.',
    applicability,
    source: 'defect-history',
    confidence: 0.8,
    reuse_policy: 'pattern_only',
    status,
  };
}

test('loads yaml assets recursively', async (t) => {
  const dir = await tempDir(t);
  const root = dir.path;
  mkdirSync(join(root, 'defect-patterns'));
  mkdirSync(join(root, 'test-patterns'));
  writeFileSync(
    join(root, 'defect-patterns', 'a.yaml'),
    yamlStringify(experience('EXP-1', ['amount'])),
    'utf8',
  );
  writeFileSync(
    join(root, 'test-patterns', 'b.yaml'),
    yamlStringify(experience('EXP-2', ['payment'])),
    'utf8',
  );
  const loaded = loadExperience(root);
  assert.deepEqual(
    new Set(loaded.map((item) => item['id'])),
    new Set(['EXP-1', 'EXP-2']),
  );
});

test('selects relevant and rejects unrelated', () => {
  const requirements = [
    {
      id: 'REQ-1',
      title: 'Minimum order amount',
      description: 'Orders below 200 are rejected.',
    },
  ];
  const experiences = [
    experience('EXP-AMOUNT', ['amount', 'minimum', 'boundary']),
    experience('EXP-PAYMENT', ['payment', 'timeout']),
  ];
  const selected = selectExperience(requirements, experiences);
  assert.deepEqual(
    selected.map((item) => item['id']),
    ['EXP-AMOUNT'],
  );
  assert.ok('matched_terms' in selected[0]);
  assert.ok(!('test_cases' in selected[0]));
});

test('inactive experience is not selected', () => {
  const requirements = [{ id: 'REQ-1', title: 'amount', description: 'amount' }];
  const selected = selectExperience(requirements, [
    experience('EXP-OLD', ['amount'], 'retired'),
  ]);
  assert.deepEqual(selected, []);
});
