import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath } from './helpers.js';

function loadYaml(path: string): Record<string, any> {
  return parseYaml(readFileSync(path, 'utf8'));
}

test('profile has required fields', () => {
  const data = loadYaml(repoPath('runtime/profiles/requirement-analyzer.agent.yaml'));
  const agent = data['agent'];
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
    assert.ok(key in agent, key);
  }
  assert.equal(agent['id'], 'requirement-analyzer');
});

test('dag has phases and loop', () => {
  const dag = loadYaml(repoPath('orchestration/dag/first-design.yaml'));
  assert.equal(dag['nodes'][0]['id'], 'A1');
  assert.equal(dag['repair_loop']['max_rounds'], 2);
});

test('capability registries are valid json', () => {
  for (const name of ['claude-code', 'dsh']) {
    JSON.parse(
      readFileSync(repoPath(`runtime/capabilities/${name}.json`), 'utf8'),
    );
  }
});

test('skill has frontmatter', () => {
  const text = readFileSync(
    repoPath('skills/requirement-analysis/SKILL.md'),
    'utf8',
  );
  assert.ok(text.startsWith('---'));
  assert.ok(text.includes('name: requirement-analysis'));
});

test('rule parses', () => {
  const rule = loadYaml(repoPath('rules/global/QA-TRACE-001.yaml'));
  assert.equal(rule['id'], 'QA-TRACE-001');
  assert.equal(rule['type'], 'mandatory');
});

test('test point profile requires obligation skill', () => {
  const data = loadYaml(
    repoPath('runtime/profiles/test-point-designer.agent.yaml'),
  );
  const agent = data['agent'];
  assert.ok(
    agent['skills']['required'].includes('coverage-obligation-derivation'),
  );
  assert.ok(agent['skills']['required'].includes('test-design-checklist'));
  assert.ok(
    agent['context']['include'].includes('coverage_obligation_ir'),
  );
});

test('module case profile requires quality review', () => {
  const data = loadYaml(
    repoPath('runtime/profiles/module-case-designer.agent.yaml'),
  );
  const agent = data['agent'];
  assert.ok(agent['skills']['required'].includes('test-case-quality-review'));
  assert.ok(agent['skills']['required'].includes('test-design-checklist'));
  assert.ok(agent['context']['include'].includes('coverage_obligation_ir'));
  assert.ok(agent['context']['include'].includes('coverage_disposition_ir'));
});

test('reviewer profile uses sanitized review input', () => {
  const data = loadYaml(
    repoPath('runtime/profiles/independent-reviewer.agent.yaml'),
  );
  const agent = data['agent'];
  assert.ok(agent['skills']['required'].includes('omission-hunt'));
  assert.ok(agent['skills']['required'].includes('test-case-quality-review'));
  const include: unknown[] = agent['context']['include'];
  assert.ok(
    include.some((item) => String(item).startsWith('review-input')),
    JSON.stringify(include),
  );
  const forbidden = new Set([
    'test_point_ir',
    'test_case_ir',
    'coverage_obligation_ir',
    'coverage_disposition_ir',
    'coverage_waiver',
  ]);
  assert.equal(
    include.some((item) => forbidden.has(String(item))),
    false,
    JSON.stringify(include),
  );
  assert.ok(
    (agent['context']['pass_2_include'] as unknown[]).includes(
      'coverage_metrics',
    ),
  );
  assert.ok(
    (agent['context']['pass_1_exclude'] as unknown[]).includes(
      'coverage_metrics',
    ),
  );
});

test('risk explorer profile includes coverage ledger', () => {
  const data = loadYaml(repoPath('runtime/profiles/risk-explorer.agent.yaml'));
  assert.ok(data['agent']['context']['include'].includes('coverage_obligation_ir'));
});

test('omission-hunt skill delegates obligation ids to the tool plane', () => {
  const skill = readFileSync(repoPath('skills/omission-hunt/SKILL.md'), 'utf8');
  // 评审员不再被要求自行计算哈希/ID。
  assert.ok(!skill.includes('由评审员按与工具相同的稳定公式'));
  assert.ok(!skill.includes('由稳定公式计算'));
  // 明确说明评审员不哈希、工具重算并去重。
  assert.ok(skill.includes('不计算 SHA-256'));
  assert.ok(skill.includes('工具平面独占'));
  assert.ok(skill.includes('canonical_key'));
  assert.ok(skill.includes('占位'));
  // 规范 target 形状已写入文档。
  for (const shape of [
    '"type":"requirement"',
    '"type":"acceptance_criterion"',
    '"type":"business_rule"',
    '"type":"decision"',
    '"type":"permission"',
    '"type":"state"',
    '"type":"data"',
    '"type":"interface"',
  ]) {
    assert.ok(skill.includes(shape), shape);
  }
  // 示例不再暗示评审员必须产出真实的 12 位哈希摘要。
  assert.doesNotMatch(skill, /"obligation_id":\s*"COB-[A-Z]+-[0-9a-f]{12}"/);
});

test('independent reviewer prompt documents tool-owned ids', () => {
  const prompt = readFileSync(
    repoPath('runtime/prompts/independent-reviewer.md'),
    'utf8',
  );
  assert.ok(!prompt.includes('按稳定公式自行计算'));
  assert.ok(prompt.includes('不计算 SHA-256'));
  assert.ok(prompt.includes('canonical_key'));
  assert.ok(prompt.includes('"type":"permission"'));
  assert.ok(prompt.includes('"type":"state"'));
});

test('document assembler uses real coverage keys', () => {
  const data = loadYaml(
    repoPath('runtime/profiles/document-assembler.agent.yaml'),
  );
  const include = new Set<string>(data['agent']['context']['include']);
  for (const key of [
    'coverage_obligation_ir',
    'coverage_disposition_ir',
    'coverage_waiver',
    'coverage_metrics',
    'review_obligations',
  ]) {
    assert.ok(include.has(key), key);
  }
  assert.ok(!include.has('coverage_data'));
});

test('test point designer names disposition output', () => {
  const prompt = readFileSync(
    repoPath('runtime/prompts/test-point-designer.md'),
    'utf8',
  );
  const skill = readFileSync(
    repoPath('skills/test-point-design/SKILL.md'),
    'utf8',
  );
  for (const text of [prompt, skill]) {
    assert.ok(text.includes('coverage-disposition-ir.json'));
  }
});

test('strategy skill uses catalog method ids', () => {
  const catalog = JSON.parse(
    readFileSync(repoPath('methods/catalog.json'), 'utf8'),
  );
  const methodIds = new Set<string>(
    catalog['methods'].map((item: { id: string }) => item['id']),
  );
  const text = readFileSync(repoPath('skills/test-strategy/SKILL.md'), 'utf8');
  for (const shorthand of [
    'permission-matrix',
    'interface-testing',
    'exception-handling',
    'collection-coverage',
    'requirement-coverage',
    'acceptance-criteria-coverage',
    'threat-scenario',
  ]) {
    assert.ok(!text.includes(shorthand), shorthand);
  }
  let inTable = false;
  let checked = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('| family |')) {
      inTable = true;
      continue;
    }
    if (inTable && line.startsWith('|---')) continue;
    if (inTable && !line.startsWith('|')) break;
    if (inTable) {
      const cells = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (cells.length < 2) continue;
      for (const rawMethod of cells[1].split('、')) {
        const method = rawMethod.trim();
        if (!method) continue;
        assert.ok(methodIds.has(method), method);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 0);
});

test('console command and card wiring', () => {
  const design = readFileSync(
    repoPath('packaging/claude-code/commands/design.md'),
    'utf8',
  );
  const change = readFileSync(
    repoPath('packaging/claude-code/commands/change.md'),
    'utf8',
  );
  const consoleCommand = readFileSync(
    repoPath('packaging/claude-code/commands/console.md'),
    'utf8',
  );
  for (const text of [design, change]) {
    assert.ok(text.includes('run-card'));
  }
  for (const needle of [
    'console/main.js',
    'console.json',
    'umask 077',
    'rm -f .atd/console.json',
    'kill -0',
    '--web-root',
  ]) {
    assert.ok(consoleCommand.includes(needle), needle);
  }
});

test('claude commands use the decision loop', () => {
  for (const file of [
    'packaging/claude-code/commands/design.md',
    'packaging/claude-code/commands/change.md',
    'packaging/claude-code/commands/run.md',
  ]) {
    const text = readFileSync(repoPath(file), 'utf8');
    assert.ok(text.includes('ask-decision'), file);
    assert.ok(text.includes('answer-decision'), file);
    assert.ok(text.includes('--via cli'), file);
    assert.ok(!text.includes('--event decision_required'), file);
  }
});

test('pipeline skill documents decision ownership', () => {
  const text = readFileSync(repoPath('skills/atd-pipeline/SKILL.md'), 'utf8');
  assert.ok(text.includes('ask-decision'));
  assert.ok(text.includes('list-decisions'));
  assert.ok(text.includes('代理不得自答'));
});

test('blocking confirmations must be decision records, not native questions', () => {
  const skill = readFileSync(repoPath('skills/atd-pipeline/SKILL.md'), 'utf8');
  assert.ok(skill.includes('AskUserQuestion'));
  assert.ok(skill.includes('decisions/'));
  assert.ok(skill.includes('init-run'));

  const run = readFileSync(
    repoPath('packaging/claude-code/commands/run.md'),
    'utf8',
  );
  assert.ok(run.includes('ask-decision'));
  assert.ok(run.includes('answer-decision'));
  assert.ok(run.includes('--via cli'));
  assert.ok(run.includes('AskUserQuestion'));
  assert.ok(run.includes('`init-run` 之前'));
});

test('README documents the decision loop', () => {
  const text = readFileSync(repoPath('README.md'), 'utf8');
  assert.ok(text.includes('ask-decision'));
  assert.ok(text.includes('answer-decision'));
  assert.ok(text.includes('先答先赢'));
  assert.ok(!text.includes('--event decision_required'));
});

test('design command documents sharding and review overlap', () => {
  const text = readFileSync(
    repoPath('packaging/claude-code/commands/design.md'),
    'utf8',
  );
  assert.ok(text.includes('partition-obligations'));
  assert.ok(text.includes('partition-test-points'));
  assert.ok(text.includes('merge-test-points'));
  assert.ok(text.includes('review-input'));
  assert.ok(text.includes('与剩余 A6 批次并行'));
});
