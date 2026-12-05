import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath } from './helpers.js';

interface ProfileCase {
  id: string;
  name: string;
  requiredSkills: string[];
  schema: string;
  promptTokens: string[];
}

const PROFILES: ProfileCase[] = [
  {
    id: 'automation-designer',
    name: '自动化设计器（Automation Designer）',
    requiredSkills: ['automation-design', 'automation-planning'],
    schema: 'automation-design-ir.schema.json',
    promptTokens: ['derive-automation-design', 'E-G1'],
  },
  {
    id: 'automation-code-generator',
    name: '自动化代码生成器（Automation Code Generator）',
    requiredSkills: ['automation-code-standard', 'automation-planning'],
    schema: 'code-manifest.schema.json',
    promptTokens: ['sync-automation-code', 'validate-code', 'E-G2'],
  },
  {
    id: 'automation-keyword-implementer',
    name: '自动化关键字实现器（Automation Keyword Implementer）',
    requiredSkills: ['automation-code-standard', 'automation-design'],
    schema: 'keyword-ir.schema.json',
    promptTokens: ['validate-code', 'keyword-ir'],
  },
  {
    id: 'automation-debugger',
    name: '自动化调试器（Automation Debugger）',
    requiredSkills: [
      'automation-code-standard',
      'automation-execution',
      'automation-failure-triage',
    ],
    schema: 'code-manifest.schema.json',
    promptTokens: ['execute-automation', 'E-G3'],
  },
  {
    id: 'automation-execution-analyst',
    name: '自动化执行分析师（Automation Execution Analyst）',
    requiredSkills: ['automation-execution'],
    schema: 'execution-report-ir.schema.json',
    promptTokens: ['preflight-execution', 'execute-automation', 'E-G3'],
  },
  {
    id: 'automation-reviewer',
    name: '自动化评审员（Automation Reviewer）',
    requiredSkills: ['automation-review', 'automation-code-standard'],
    schema: 'automation-review-report.schema.json',
    promptTokens: ['automation-review-input', 'E-G4'],
  },
];

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

function profilePath(id: string): string {
  return repoPath('runtime', 'profiles', `${id}.agent.yaml`);
}

function promptPath(id: string): string {
  return repoPath('runtime', 'prompts', `${id}.md`);
}

function loadProfile(id: string): Record<string, any> {
  return parseYaml(readText(profilePath(id))) as Record<string, any>;
}

function loadRegistrySkills(): Set<string> {
  const registry = parseYaml(
    readText(repoPath('skills', 'registry.yaml')),
  ) as Record<string, any>;
  return new Set(
    (registry['skills'] as Array<Record<string, any>>).map((skill) =>
      String(skill['id']),
    ),
  );
}

test('automation agent profiles have the required shape', () => {
  for (const expected of PROFILES) {
    const agent = loadProfile(expected.id)['agent'];
    assert.ok(agent, `${expected.id}: missing agent block`);
    assert.equal(agent['id'], expected.id, `${expected.id}: agent.id`);
    assert.equal(agent['name'], expected.name, `${expected.id}: agent.name`);
    assert.ok(
      ['specialist', 'reviewer'].includes(agent['role']),
      `${expected.id}: role must be specialist or reviewer`,
    );
    assert.equal(agent['runtime']['provider'], 'any', `${expected.id}: provider`);
    assert.equal(
      agent['runtime']['execution_mode'],
      'spawn',
      `${expected.id}: execution_mode`,
    );
    assert.ok(agent['runtime']['model_profile'], `${expected.id}: model_profile`);
    assert.deepEqual(
      agent['skills']['required'],
      expected.requiredSkills,
      `${expected.id}: required skills`,
    );
    assert.ok(
      Array.isArray(agent['skills']['optional']),
      `${expected.id}: optional skills must be an array`,
    );
    assert.ok(
      Array.isArray(agent['methods']['required']),
      `${expected.id}: required methods must be an array`,
    );
    assert.ok(
      (agent['rules']['scopes'] as string[]).length > 0,
      `${expected.id}: rules.scopes`,
    );
    assert.equal(agent['context']['mode'], 'artifact_only', `${expected.id}: context.mode`);
    assert.ok(
      (agent['context']['include'] as string[]).includes('task'),
      `${expected.id}: context.include must contain task`,
    );
    assert.ok(
      (agent['context']['exclude'] as string[]).includes('full_conversation'),
      `${expected.id}: must exclude full_conversation`,
    );
    assert.equal(agent['output']['schema'], expected.schema, `${expected.id}: output.schema`);
    assert.equal(agent['output']['format'], 'json', `${expected.id}: output.format`);
    assert.ok(
      Number.isInteger(agent['limits']['timeout_seconds']) &&
        agent['limits']['timeout_seconds'] > 0,
      `${expected.id}: limits.timeout_seconds`,
    );
    assert.ok(
      Number.isInteger(agent['limits']['retry']) && agent['limits']['retry'] >= 0,
      `${expected.id}: limits.retry`,
    );
  }
});

test('every required skill exists in skills/registry.yaml', () => {
  const knownSkills = loadRegistrySkills();
  for (const expected of PROFILES) {
    const required = loadProfile(expected.id)['agent']['skills']['required'] as string[];
    for (const skill of required) {
      assert.ok(
        knownSkills.has(skill),
        `${expected.id}: required skill ${skill} is not in skills/registry.yaml`,
      );
    }
  }
});

test('every output schema exists under schemas/', () => {
  for (const expected of PROFILES) {
    const path = repoPath('schemas', expected.schema);
    assert.doesNotThrow(
      () => readText(path),
      `${expected.id}: missing output schema ${path}`,
    );
    const schema = JSON.parse(readText(path)) as Record<string, any>;
    assert.equal(schema['$id'], expected.schema, `${expected.id}: schema $id`);
  }
});

test('every prompt exists, names its agent, and cites a CLI command or gate', () => {
  for (const expected of PROFILES) {
    const path = promptPath(expected.id);
    assert.doesNotThrow(
      () => readText(path),
      `${expected.id}: missing prompt ${path}`,
    );
    const text = readText(path);
    assert.ok(
      text.includes(expected.id) || text.includes(expected.name),
      `${expected.id}: prompt must name the agent`,
    );
    assert.ok(
      text.includes('node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js"'),
      `${expected.id}: prompt must use the ATD CLI`,
    );
    for (const token of expected.promptTokens) {
      assert.ok(
        text.includes(token),
        `${expected.id}: prompt must mention ${token}`,
      );
    }
  }
});

test('no automation profile references a missing prompt, skill, or schema', () => {
  const knownSkills = loadRegistrySkills();
  for (const expected of PROFILES) {
    const agent = loadProfile(expected.id)['agent'];

    assert.doesNotThrow(
      () => readText(promptPath(expected.id)),
      `${expected.id}: profile has no matching prompt`,
    );

    const schema = agent['output']['schema'] as string;
    assert.ok(schema, `${expected.id}: output.schema must be set`);
    assert.doesNotThrow(
      () => readText(repoPath('schemas', schema)),
      `${expected.id}: output.schema ${schema} does not exist`,
    );

    const skills = [
      ...(agent['skills']['required'] as string[]),
      ...((agent['skills']['optional'] as string[]) ?? []),
    ];
    for (const skill of skills) {
      assert.ok(
        knownSkills.has(skill),
        `${expected.id}: skill ${skill} is missing from skills/registry.yaml`,
      );
    }
  }
});
