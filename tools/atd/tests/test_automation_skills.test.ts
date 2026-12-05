import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath } from './helpers.js';

const SKILLS: Array<{ id: string; tokens: string[] }> = [
  {
    id: 'automation-design',
    tokens: ['derive-automation-design', 'E-G1'],
  },
  {
    id: 'automation-planning',
    tokens: ['plan-automation', 'scaffold-automation', 'plan-incremental-automation'],
  },
  {
    id: 'automation-code-standard',
    tokens: ['sync-automation-code', 'validate-code', 'E-G2'],
  },
  {
    id: 'automation-execution',
    tokens: ['preflight-execution', 'execute-automation', 'E-G3'],
  },
  {
    id: 'automation-review',
    tokens: ['automation-review-input', 'E-G4'],
  },
  {
    id: 'automation-change',
    tokens: ['automation-change-set', 'scaffold-incremental-automation'],
  },
  {
    id: 'automation-failure-triage',
    tokens: ['environment', 'sut_bug', 'flake', 'sync-automation-code'],
  },
  {
    id: 'automation-scene-playbook',
    tokens: ['common', 'browser', 'mcp', 'desktop', 'automation-session'],
  },
];

test('automation skills have frontmatter', () => {
  for (const { id } of SKILLS) {
    const text = readFileSync(repoPath('skills', id, 'SKILL.md'), 'utf8');
    assert.ok(text.startsWith('---'), id);
    assert.ok(text.includes(`name: ${id}`), id);
  }
});

test('registry lists automation skills with automation phases', () => {
  const registry = parseYaml(
    readFileSync(repoPath('skills', 'registry.yaml'), 'utf8'),
  ) as Record<string, any>;
  const byId = new Map<string, Record<string, any>>(
    (registry['skills'] as Array<Record<string, any>>).map((skill) => [
      String(skill['id']),
      skill,
    ]),
  );
  for (const { id } of SKILLS) {
    const skill = byId.get(id);
    assert.ok(skill, id);
    assert.equal(skill['category'], 'automation', id);
    const phases = skill['applicable_phases'] as unknown[];
    assert.ok(
      phases.some((phase) => String(phase).startsWith('AUTO-')),
      `${id} must declare an AUTO- phase`,
    );
  }
});

test('automation skills reference their tools and gates', () => {
  for (const { id, tokens } of SKILLS) {
    const text = readFileSync(repoPath('skills', id, 'SKILL.md'), 'utf8');
    for (const token of tokens) {
      assert.ok(text.includes(token), `${id} must mention ${token}`);
    }
  }
});
