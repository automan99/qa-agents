import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { stringify as yamlStringify } from 'yaml';

import {
  loadRuleLayers,
  loadRuleScopes,
  resolveRuleConflicts,
  selectRulesLayered,
} from '../rules.js';
import type { Obj } from '../rules.js';
import { repoPath, runCli, tempDir } from './helpers.js';

function rule(
  ruleId: string,
  scope: string,
  ruleType = 'default',
  overrides: Obj = {},
): Obj {
  return {
    id: ruleId,
    name: ruleId,
    scope,
    type: ruleType,
    priority: 100,
    instruction: ['do_it'],
    validation: [],
    enabled: true,
    ...overrides,
  };
}

test('test_project_cannot_override_global_mandatory', () => {
  const [effective, conflicts] = resolveRuleConflicts([
    rule('QA-1', 'global', 'mandatory'),
    rule('QA-2', 'project', 'default', { overrides: ['QA-1'] }),
  ]);
  assert.ok(conflicts.length > 0);
  assert.deepEqual(
    effective.map((item) => item['id']).sort(),
    ['QA-1', 'QA-2'],
  );
});

test('test_project_can_override_global_default', () => {
  const [effective, conflicts] = resolveRuleConflicts([
    rule('QA-1', 'global', 'default'),
    rule('QA-2', 'project', 'default', { overrides: ['QA-1'] }),
  ]);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(
    effective.map((item) => item['id']),
    ['QA-2'],
  );
});

test('test_higher_scope_wins_duplicate_id', () => {
  const [effective, conflicts] = resolveRuleConflicts([
    rule('QA-1', 'global', 'default'),
    rule('QA-1', 'project', 'default'),
  ]);
  assert.deepEqual(conflicts, []);
  assert.equal(effective.length, 1);
  assert.equal(effective[0]['scope'], 'project');
});

test('test_layered_selection', () => {
  const scopes = loadRuleScopes(repoPath('rules'));
  assert.ok('global' in scopes);
  const [selected, conflicts] = selectRulesLayered(
    Object.values(scopes).flat(),
    ['global'],
  );
  assert.deepEqual(conflicts, []);
  assert.ok(selected.length > 0);
});

test('test_cli_reports_conflict', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  await mkdir(join(root, 'global'), { recursive: true });
  await mkdir(join(root, 'project'), { recursive: true });
  await writeFile(
    join(root, 'global', 'QA-1.yaml'),
    yamlStringify(rule('QA-1', 'global', 'mandatory')),
    'utf8',
  );
  await writeFile(
    join(root, 'project', 'QA-2.yaml'),
    yamlStringify(rule('QA-2', 'project', 'default', { overrides: ['QA-1'] })),
    'utf8',
  );
  const result = await runCli([
    'select-rules',
    '--rules-root',
    root,
    '--scope',
    'global',
  ]);
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('QA-1'));
});

test('test_cli_writes_structured_conflict_report', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  await mkdir(join(root, 'global'), { recursive: true });
  await mkdir(join(root, 'project'), { recursive: true });
  await writeFile(
    join(root, 'global', 'QA-1.yaml'),
    yamlStringify(rule('QA-1', 'global', 'mandatory')),
    'utf8',
  );
  await writeFile(
    join(root, 'project', 'QA-2.yaml'),
    yamlStringify(rule('QA-2', 'project', 'default', { overrides: ['QA-1'] })),
    'utf8',
  );
  const report = join(tmp.path, 'conflicts.json');
  const result = await runCli([
    'select-rules',
    '--rules-root',
    root,
    '--scope',
    'global',
    '--report',
    report,
  ]);
  assert.notEqual(result.status, 0);
  const data = JSON.parse(await readFile(report, 'utf8')) as Obj;
  assert.equal(data['status'], 'fail');
  assert.ok(
    (data['conflicts'] as string[]).some((conflict) =>
      conflict.includes('QA-1'),
    ),
  );
});

test('test_scope_directory_mismatch_is_reported', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  await mkdir(join(root, 'project'), { recursive: true });
  await writeFile(
    join(root, 'project', 'QA-1.yaml'),
    yamlStringify(rule('QA-1', 'global', 'default')),
    'utf8',
  );
  const [rules, errors] = loadRuleLayers(root);
  assert.equal(rules.length, 1);
  assert.ok(
    errors.some((error) => error.includes('scope') && error.includes('QA-1')),
  );
});

test('test_malformed_rule_file_is_reported', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  await mkdir(join(root, 'global'), { recursive: true });
  await writeFile(join(root, 'global', 'bad.yaml'), 'id: [unclosed', 'utf8');
  const [rules, errors] = loadRuleLayers(root);
  assert.deepEqual(rules, []);
  assert.ok(
    errors.some((error) => error.includes('bad.yaml')),
    errors.join('\n'),
  );
});

test('test_rule_without_id_is_reported', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  await mkdir(join(root, 'global'), { recursive: true });
  await writeFile(
    join(root, 'global', 'empty.yaml'),
    yamlStringify({ name: 'no id' }),
    'utf8',
  );
  const [rules, errors] = loadRuleLayers(root);
  assert.deepEqual(rules, []);
  assert.ok(
    errors.some((error) => error.includes('empty.yaml')),
    errors.join('\n'),
  );
});

test('test_flat_malformed_rule_file_is_reported', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'flat');
  await mkdir(root);
  await writeFile(join(root, 'bad.yaml'), 'id: [unclosed', 'utf8');
  const [rules, errors] = loadRuleLayers(root);
  assert.deepEqual(rules, []);
  assert.ok(
    errors.some((error) => error.includes('bad.yaml')),
    errors.join('\n'),
  );
});

test('test_dangling_override_is_reported', () => {
  const [effective, conflicts] = resolveRuleConflicts([
    rule('QA-2', 'project', 'default', { overrides: ['QA-9'] }),
  ]);
  assert.deepEqual(
    effective.map((item) => item['id']),
    ['QA-2'],
  );
  assert.ok(conflicts.some((conflict) => conflict.includes('QA-9')));
});

test('test_layered_cli_selects_all_four_scopes', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  for (const scope of ['global', 'domain', 'project', 'user']) {
    await mkdir(join(root, scope), { recursive: true });
    await writeFile(
      join(root, scope, `${scope.toUpperCase()}-1.yaml`),
      yamlStringify(rule(`${scope.toUpperCase()}-1`, scope)),
      'utf8',
    );
  }
  const result = await runCli([
    'select-rules',
    '--rules-root',
    root,
    '--scope',
    'global',
    '--scope',
    'domain',
    '--scope',
    'project',
    '--scope',
    'user',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const selected = JSON.parse(result.stdout) as Obj[];
  assert.deepEqual(
    selected.map((item) => item['id']).sort(),
    ['DOMAIN-1', 'GLOBAL-1', 'PROJECT-1', 'USER-1'],
  );
});

test('test_layered_cli_rejects_scope_directory_mismatch', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  await mkdir(join(root, 'project'), { recursive: true });
  await writeFile(
    join(root, 'project', 'QA-1.yaml'),
    yamlStringify(rule('QA-1', 'global')),
    'utf8',
  );
  const result = await runCli(['select-rules', '--rules-root', root]);
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('scope'));
});

test('test_cli_selects_rules_from_multiple_roots', async (t) => {
  const tmp = await tempDir(t);
  const base = join(tmp.path, 'base');
  const overlay = join(tmp.path, 'overlay');
  await mkdir(join(base, 'global'), { recursive: true });
  await mkdir(join(overlay, 'project'), { recursive: true });
  await writeFile(
    join(base, 'global', 'GLOBAL-1.yaml'),
    yamlStringify(rule('GLOBAL-1', 'global')),
    'utf8',
  );
  await writeFile(
    join(overlay, 'project', 'PROJECT-1.yaml'),
    yamlStringify(rule('PROJECT-1', 'project')),
    'utf8',
  );
  const result = await runCli([
    'select-rules',
    '--rules-root',
    base,
    '--rules-root',
    overlay,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const selected = JSON.parse(result.stdout) as Obj[];
  assert.deepEqual(
    selected.map((item) => item['id']).sort(),
    ['GLOBAL-1', 'PROJECT-1'],
  );
});

test('test_cli_rejects_duplicate_id_in_same_scope_across_roots', async (t) => {
  const tmp = await tempDir(t);
  const base = join(tmp.path, 'base');
  const overlay = join(tmp.path, 'overlay');
  await mkdir(join(base, 'global'), { recursive: true });
  await mkdir(join(overlay, 'global'), { recursive: true });
  for (const root of [base, overlay]) {
    await writeFile(
      join(root, 'global', 'QA-1.yaml'),
      yamlStringify(rule('QA-1', 'global')),
      'utf8',
    );
  }
  const result = await runCli([
    'select-rules',
    '--rules-root',
    base,
    '--rules-root',
    overlay,
  ]);
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('重复'));
});
