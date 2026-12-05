import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath } from './helpers.js';

const NEW_SKILLS = [
  'coverage-obligation-derivation',
  'test-design-checklist',
  'omission-hunt',
  'test-case-quality-review',
];

test('new skills have frontmatter', () => {
  for (const name of NEW_SKILLS) {
    const text = readFileSync(repoPath('skills', name, 'SKILL.md'), 'utf8');
    assert.ok(text.startsWith('---'));
    assert.ok(text.includes(`name: ${name}`));
  }
});

test('registry lists new skills', () => {
  const registry = parseYaml(
    readFileSync(repoPath('skills', 'registry.yaml'), 'utf8'),
  );
  const ids = new Set<string>(
    registry['skills'].map((skill: { id: string }) => skill['id']),
  );
  for (const name of NEW_SKILLS) assert.ok(ids.has(name), name);
});

test('review rubric mentions omission hunt', () => {
  const text = readFileSync(
    repoPath('skills', 'review-rubric', 'SKILL.md'),
    'utf8',
  );
  assert.ok(text.includes('遗漏狩猎'));
});
