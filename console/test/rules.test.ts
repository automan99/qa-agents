import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { effectiveRules } from '../src/rulesStore.js';
import { TOKEN } from './helpers.js';

test('lists rules, returns detail, and computes the effective set', async () => {
  const app = buildServer(loadConfig({ token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  const list = await app.inject({ url: '/api/rules', headers: auth });
  assert.equal(list.statusCode, 200);
  const items = list.json().items as Array<Record<string, unknown>>;
  const ids = items.map((item) => item.id);
  assert.ok(ids.includes('QA-CASE-001'));
  assert.ok(ids.includes('QA-COV-001'));
  assert.ok(ids.includes('QA-TRACE-001'));
  const cov = items.find((item) => item.id === 'QA-COV-001') as Record<string, unknown>;
  assert.equal(cov.scope, 'global');
  assert.equal(cov.type, 'mandatory');
  assert.equal(cov.enabled, true);
  assert.equal(cov.file, 'rules/global/QA-COV-001.yaml');

  const detail = await app.inject({ url: '/api/rules/QA-COV-001', headers: auth });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().id, 'QA-COV-001');
  assert.equal(
    (await app.inject({ url: '/api/rules/NOPE', headers: auth })).statusCode,
    404,
  );

  const effective = await app.inject({ url: '/api/rules/effective', headers: auth });
  assert.equal(effective.statusCode, 200);
  const selectedIds = effective.json().selected.map(
    (rule: { id: string }) => rule.id,
  );
  assert.ok(selectedIds.includes('QA-CASE-001'));
  assert.ok(selectedIds.includes('QA-COV-001'));
  assert.ok(selectedIds.includes('QA-TRACE-001'));

  const conflicts = await app.inject({
    url: '/api/rules/conflicts',
    headers: auth,
  });
  assert.deepEqual(conflicts.json().conflicts, []);
  await app.close();
});

test('reports conflicts from a temporary rules root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-rules-conflict-'));
  await mkdir(join(root, 'global'), { recursive: true });
  await mkdir(join(root, 'project'), { recursive: true });
  await writeFile(
    join(root, 'global', 'QA-COV-001.yaml'),
    [
      'id: QA-COV-001',
      'name: coverage',
      'scope: global',
      'type: mandatory',
      'priority: 100',
      'category: coverage',
      'condition: []',
      'instruction: []',
      'validation: []',
      'version: 1.0.0',
      'enabled: true',
    ].join('\n'),
  );
  await writeFile(
    join(root, 'project', 'PROJ-OVERRIDE.yaml'),
    [
      'id: PROJ-OVERRIDE',
      'name: override',
      'scope: project',
      'type: default',
      'priority: 10',
      'category: coverage',
      'condition: []',
      'instruction: []',
      'validation: []',
      'overrides: [QA-COV-001]',
      'version: 1.0.0',
      'enabled: true',
    ].join('\n'),
  );
  const result = await effectiveRules(loadConfig({ token: TOKEN }), root);
  assert.equal(result.selected.length, 0);
  assert.ok(result.conflicts.length > 0);
});
