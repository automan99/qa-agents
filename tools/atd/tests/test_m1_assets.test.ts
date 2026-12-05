import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath, runScript, tempDir } from './helpers.js';

const AGENTS = [
  'requirement-analyzer',
  'experience-retriever',
  'test-strategist',
  'test-modeler',
  'test-point-designer',
  'module-case-designer',
  'risk-explorer',
  'independent-reviewer',
  'document-assembler',
];

const SKILLS = [
  'requirement-analysis',
  'experience-retrieval',
  'test-strategy',
  'test-modeling',
  'test-point-design',
  'test-case-standard',
  'coverage-analysis',
  'review-rubric',
  'risk-analysis',
];

const METHODS = [
  'boundary-value',
  'equivalence-partitioning',
  'decision-table',
  'state-transition',
  'scenario',
  'exception',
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

test('registry has active m1 skills', () => {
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

test('method documents exist', () => {
  for (const method of METHODS) {
    const path = repoPath(`methods/functional/${method}/METHOD.md`);
    assert.ok(existsSync(path), path);
    assert.ok(readFileSync(path, 'utf8').length > 80, path);
  }
});

test('m1 rules exist', () => {
  for (const ruleId of ['QA-CASE-001', 'QA-COV-001']) {
    const rule = parseYaml(
      readFileSync(repoPath(`rules/global/${ruleId}.yaml`), 'utf8'),
    );
    assert.equal(rule['id'], ruleId);
  }
});

test('methods are separate from skills', () => {
  const data = parseYaml(
    readFileSync(
      repoPath('runtime/profiles/module-case-designer.agent.yaml'),
      'utf8',
    ),
  );
  const agent = data['agent'];
  assert.ok(agent['methods']['required'].includes('boundary-value'));
  assert.ok(!agent['skills']['required'].includes('boundary-value'));
});

test('build renders all agents', async (t) => {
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
    (await import('node:fs')).readdirSync(join(out, 'claude-code', 'agents')),
  );
  for (const agent of AGENTS) {
    assert.ok(rendered.has(`${agent}.md`), agent);
  }
});
