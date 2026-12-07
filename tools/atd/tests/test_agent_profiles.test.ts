import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath } from './helpers.js';

test('deep agents keep 600s/1 retry, fast agents use 300s/1 retry', () => {
  const profiles = ['requirement-analyzer', 'test-point-designer', 'module-case-designer', 'independent-reviewer', 'experience-retriever', 'test-strategist', 'test-modeler', 'document-assembler'];
  for (const name of profiles) {
    const data = parseYaml(readFileSync(repoPath('runtime', 'profiles', `${name}.agent.yaml`), 'utf8')) as any;
    assert.equal(data.agent.limits.retry, 1, `${name} retry`);
    assert.ok([300, 600].includes(data.agent.limits.timeout_seconds), `${name} timeout_seconds`);
  }
});

test('deep agents use 600s and fast agents use 300s', () => {
  const deep = ['requirement-analyzer', 'test-point-designer', 'module-case-designer', 'independent-reviewer'];
  const fast = ['experience-retriever', 'test-strategist', 'test-modeler', 'document-assembler'];
  for (const name of deep) {
    const data = parseYaml(readFileSync(repoPath('runtime', 'profiles', `${name}.agent.yaml`), 'utf8')) as any;
    assert.equal(data.agent.limits.timeout_seconds, 600, `${name} timeout_seconds`);
  }
  for (const name of fast) {
    const data = parseYaml(readFileSync(repoPath('runtime', 'profiles', `${name}.agent.yaml`), 'utf8')) as any;
    assert.equal(data.agent.limits.timeout_seconds, 300, `${name} timeout_seconds`);
  }
});

test('independent reviewer explicitly declares tools and tool-owned ids', () => {
  const data = parseYaml(
    readFileSync(repoPath('runtime', 'profiles', 'independent-reviewer.agent.yaml'), 'utf8'),
  ) as any;
  const agent = data.agent;
  assert.ok(Array.isArray(agent.tools), 'reviewer profile must declare tools');
  assert.deepEqual(agent.tools.slice(0, 2), ['Read', 'Write']);
  const notes = String(agent.context.notes ?? '');
  assert.ok(notes.includes('不计算 SHA-256'), notes);
  assert.ok(notes.includes('工具平面'), notes);
});
