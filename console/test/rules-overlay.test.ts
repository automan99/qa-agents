import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadConfig } from '../src/config.js';
import {
  effectiveRules,
  listRules,
  saveRule,
  setRuleEnabled,
} from '../src/rulesStore.js';
import { TOKEN } from './helpers.js';

function ruleYaml(
  id: string,
  scope: string,
  type = 'default',
  extra: Record<string, unknown> = {},
): string {
  const data = {
    id,
    name: id,
    scope,
    type,
    priority: 10,
    category: 'test',
    condition: [],
    instruction: ['do_it'],
    validation: [],
    version: '1.0.0',
    enabled: true,
    ...extra,
  };
  return Object.entries(data)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join('\n');
}

async function roots(): Promise<{
  shipped: string;
  overlay: string;
  config: ReturnType<typeof loadConfig>;
}> {
  const base = await mkdtemp(join(tmpdir(), 'atd-rules-overlay-'));
  const shipped = join(base, 'plugin', 'rules');
  const overlay = join(base, 'project', 'rules');
  await mkdir(join(shipped, 'global'), { recursive: true });
  await mkdir(join(overlay, 'user'), { recursive: true });
  await writeFile(
    join(shipped, 'global', 'GLOBAL-MANDATORY.yaml'),
    ruleYaml('GLOBAL-MANDATORY', 'global', 'mandatory'),
  );
  await writeFile(
    join(shipped, 'global', 'GLOBAL-DEFAULT.yaml'),
    ruleYaml('GLOBAL-DEFAULT', 'global', 'default'),
  );
  await writeFile(
    join(overlay, 'user', 'USER-1.yaml'),
    ruleYaml('USER-1', 'user', 'supplementary'),
  );
  return {
    shipped,
    overlay,
    config: loadConfig({ token: TOKEN, rulesRoot: shipped, rulesOverlay: overlay }),
  };
}

test('lists shipped rules as read-only and overlay rules as editable', async () => {
  const { config } = await roots();
  const items = await listRules(config);
  const mandatory = items.find((item) => item.id === 'GLOBAL-MANDATORY');
  const globalDefault = items.find((item) => item.id === 'GLOBAL-DEFAULT');
  const user = items.find((item) => item.id === 'USER-1');

  assert.equal(mandatory?.source, 'shipped');
  assert.equal(mandatory?.editable, false);
  assert.equal(globalDefault?.source, 'shipped');
  assert.equal(globalDefault?.editable, true);
  assert.equal(user?.source, 'overlay');
  assert.equal(user?.editable, true);
});

test('editing a shipped default creates a project override', async () => {
  const { config, shipped, overlay } = await roots();
  const before = await readFile(
    join(shipped, 'global', 'GLOBAL-DEFAULT.yaml'),
    'utf8',
  );

  const result = await saveRule(config, {
    rule: {
      id: 'GLOBAL-DEFAULT',
      name: 'overridden',
      scope: 'global',
      type: 'default',
      priority: 10,
      category: 'test',
      condition: [],
      instruction: ['do_it'],
      validation: [],
      version: '1.0.0',
      enabled: true,
    },
  });

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.rule.source, 'overlay');
  assert.equal(result.rule.scope, 'project');
  assert.equal(
    await readFile(join(shipped, 'global', 'GLOBAL-DEFAULT.yaml'), 'utf8'),
    before,
  );
  const saved = parseYaml(
    await readFile(join(overlay, 'project', 'GLOBAL-DEFAULT.yaml'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(saved.scope, 'project');
  assert.equal(saved.name, 'overridden');
});

test('editing a shipped mandatory rule is rejected without touching files', async () => {
  const { config, shipped, overlay } = await roots();
  const before = await readFile(
    join(shipped, 'global', 'GLOBAL-MANDATORY.yaml'),
    'utf8',
  );

  const result = await saveRule(config, {
    rule: {
      id: 'GLOBAL-MANDATORY',
      name: 'changed',
      scope: 'global',
      type: 'mandatory',
      priority: 10,
      category: 'test',
      condition: [],
      instruction: ['do_it'],
      validation: [],
      version: '1.0.0',
      enabled: true,
    },
  });

  assert.equal(result.ok, false);
  if (result.ok) {
    return;
  }
  assert.ok(result.conflicts.some((item) => item.includes('mandatory')));
  assert.equal(
    await readFile(join(shipped, 'global', 'GLOBAL-MANDATORY.yaml'), 'utf8'),
    before,
  );
  await assert.rejects(
    () => readFile(join(overlay, 'project', 'GLOBAL-MANDATORY.yaml'), 'utf8'),
    (error: unknown) =>
      typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT',
  );
});

test('new rules may only target writable project or user scopes', async () => {
  const { config, overlay } = await roots();
  const baseRule = {
    id: 'NEW-1',
    name: 'new',
    scope: 'global',
    type: 'default',
    priority: 10,
    category: 'test',
    condition: [],
    instruction: ['do_it'],
    validation: [],
    version: '1.0.0',
    enabled: true,
  };

  const rejected = await saveRule(config, { rule: baseRule });
  assert.equal(rejected.ok, false);

  const accepted = await saveRule(config, {
    rule: { ...baseRule, scope: 'project' },
  });
  assert.equal(accepted.ok, true);
  const saved = parseYaml(
    await readFile(join(overlay, 'project', 'NEW-1.yaml'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(saved.scope, 'project');
});

test('effective rules use the project override from both roots', async () => {
  const { config } = await roots();
  const saved = await saveRule(config, {
    rule: {
      id: 'GLOBAL-DEFAULT',
      name: 'effective-project',
      scope: 'global',
      type: 'default',
      priority: 10,
      category: 'test',
      condition: [],
      instruction: ['do_it'],
      validation: [],
      version: '1.0.0',
      enabled: true,
    },
  });
  assert.equal(saved.ok, true);

  const effective = await effectiveRules(config);
  const rule = effective.selected.find(
    (item) => item.id === 'GLOBAL-DEFAULT',
  );
  assert.equal(rule?.scope, 'project');
  assert.equal(rule?.name, 'effective-project');
});

test('disabling a shipped default writes a disabled project override', async () => {
  const { config, overlay } = await roots();
  const result = await setRuleEnabled(config, 'GLOBAL-DEFAULT', false);
  assert.equal(result.ok, true);
  const saved = parseYaml(
    await readFile(join(overlay, 'project', 'GLOBAL-DEFAULT.yaml'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(saved.enabled, false);
  assert.equal(saved.scope, 'project');
});
