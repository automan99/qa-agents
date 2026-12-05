import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath, runScript, tempDir } from './helpers.js';

const AGENTS = [
  'document-diff-agent',
  'change-analyzer',
  'impact-analyzer',
  'incremental-designer',
  'regression-reviewer',
];

const SKILLS = [
  'document-diff',
  'semantic-change-analysis',
  'impact-analysis',
  'incremental-generation',
  'regression-review',
];

test('profiles and prompts', () => {
  for (const agentId of AGENTS) {
    const profile = parseYaml(
      readFileSync(
        repoPath(`runtime/profiles/${agentId}.agent.yaml`),
        'utf8',
      ),
    );
    const agent = profile['agent'];
    assert.equal(agent['id'], agentId);
    for (const key of [
      'id',
      'role',
      'runtime',
      'skills',
      'rules',
      'context',
      'output',
      'limits',
    ]) {
      assert.ok(key in agent, `${agentId}: ${key}`);
    }
    const prompt = repoPath(`runtime/prompts/${agentId}.md`);
    assert.ok(existsSync(prompt), prompt);
    assert.ok(readFileSync(prompt, 'utf8').length > 100, prompt);
  }
});

test('registry has m2 skills', () => {
  const registry = parseYaml(
    readFileSync(repoPath('skills/registry.yaml'), 'utf8'),
  );
  const active = new Set<string>(
    registry['skills']
      .filter((skill: { status?: string }) => skill['status'] === 'active')
      .map((skill: { id: string }) => skill['id']),
  );
  for (const skill of SKILLS) assert.ok(active.has(skill), skill);
});

test('build renders change agents', async (t) => {
  const tmp = await tempDir(t);
  const out = join(tmp.path, 'dist');
  const result = await runScript('build.mjs', [
    '--target',
    'claude-code',
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const rendered = new Set(
    readdirSync(join(out, 'claude-code', 'agents')).map((name) =>
      name.replace(/\.md$/, ''),
    ),
  );
  for (const agent of AGENTS) assert.ok(rendered.has(agent), agent);
  assert.ok(rendered.size >= 14);
});
