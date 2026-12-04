import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadConfig } from '../src/config.js';
import { saveRule, setRuleEnabled } from '../src/rulesStore.js';
import { TOKEN } from './helpers.js';

const CONFIG = loadConfig({ token: TOKEN });

async function rulesRoot(globalType = 'mandatory'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-rules-save-'));
  for (const scope of ['global', 'domain', 'project', 'user']) {
    await mkdir(join(root, scope), { recursive: true });
  }
  await writeFile(
    join(root, 'global', 'QA-CASE-001.yaml'),
    [
      'id: QA-CASE-001',
      'name: expected results',
      'scope: global',
      'type: ' + globalType,
      'priority: 100',
      'category: case_quality',
      'condition: []',
      'instruction: [provide_expected_result]',
      'validation: [case_expected_results_non_empty]',
      'version: 1.0.0',
      'enabled: true',
    ].join('\n'),
  );
  return root;
}

function newUserRule(): Record<string, unknown> {
  return {
    id: 'USER-1',
    name: 'user rule',
    scope: 'user',
    type: 'default',
    priority: 10,
    category: 'case_quality',
    condition: [],
    instruction: ['do_something'],
    validation: [],
    version: '1.0.0',
    enabled: true,
    'x-extra': 'kept',
  };
}

test('saves a new rule preserving unknown fields', async () => {
  const root = await rulesRoot();
  const result = await saveRule(CONFIG, { rule: newUserRule() }, root);
  assert.equal(result.ok, true);
  const saved = parseYaml(
    await readFile(join(root, 'user', 'USER-1.yaml'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(saved['x-extra'], 'kept');
  assert.equal(saved.scope, 'user');
});

test('rejects disabling or downgrading a mandatory rule', async () => {
  const root = await rulesRoot();
  const globalFile = join(root, 'global', 'QA-CASE-001.yaml');
  const before = await readFile(globalFile, 'utf8');
  const raw = parseYaml(before) as Record<string, unknown>;

  const disabled = await saveRule(
    CONFIG,
    { rule: { ...raw, enabled: false } },
    root,
  );
  assert.equal(disabled.ok, false);
  assert.equal(await readFile(globalFile, 'utf8'), before);

  const downgraded = await saveRule(
    CONFIG,
    { rule: { ...raw, type: 'default' } },
    root,
  );
  assert.equal(downgraded.ok, false);

  const toggle = await setRuleEnabled(CONFIG, 'QA-CASE-001', false, root);
  assert.equal(toggle.ok, false);

  const confirmed = await saveRule(
    CONFIG,
    { rule: { ...raw, type: 'default' }, confirmDowngrade: true },
    root,
  );
  assert.equal(confirmed.ok, true);
  const saved = parseYaml(await readFile(globalFile, 'utf8')) as Record<
    string,
    unknown
  >;
  assert.equal(saved.type, 'default');
});

test('rejects invalid ids and scopes', async () => {
  const root = await rulesRoot();
  await assert.rejects(
    () => saveRule(CONFIG, { rule: { ...newUserRule(), id: '../x' } }, root),
    (error: unknown) =>
      typeof error === 'object' && error !== null && (error as { statusCode?: number }).statusCode === 400,
  );
  await assert.rejects(
    () => saveRule(CONFIG, { rule: { ...newUserRule(), scope: 'bogus' } }, root),
    (error: unknown) =>
      typeof error === 'object' && error !== null && (error as { statusCode?: number }).statusCode === 400,
  );
});

test('rejects a lower-scope override of a mandatory rule', async () => {
  const root = await rulesRoot();
  const result = await saveRule(
    CONFIG,
    {
      rule: {
        ...newUserRule(),
        id: 'PROJ-1',
        scope: 'project',
        overrides: ['QA-CASE-001'],
      },
    },
    root,
  );
  assert.equal(result.ok, false);
  await assert.rejects(
    () => stat(join(root, 'project', 'PROJ-1.yaml')),
    (error: unknown) =>
      typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT',
  );
});
