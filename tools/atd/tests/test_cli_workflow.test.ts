import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { readJson, runCli, tempDir } from './helpers.js';

async function makeDoc(dir: string): Promise<string> {
  const doc = join(dir, 'prd.md');
  await writeFile(doc, '# 订单需求\n\n提交订单。\n', 'utf8');
  return doc;
}

test('plan-workflow chooses first-design when no baseline exists', async (t) => {
  const dir = await tempDir(t);
  const doc = await makeDoc(dir.path);
  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--doc',
    doc,
    '--root',
    join(dir.path, '.atd'),
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout) as Record<string, any>;
  assert.equal(plan['artifact_type'], 'workflow_plan_ir');
  assert.equal(plan['intent'], 'first-design');
  assert.deepEqual(
    (plan['steps'] as Array<Record<string, any>>).map((step) => step['kind']),
    ['first-design'],
  );
  assert.equal(plan['confirmation']['required'], true);
});

test('plan-workflow appends automation when requested', async (t) => {
  const dir = await tempDir(t);
  const doc = await makeDoc(dir.path);
  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--doc',
    doc,
    '--root',
    join(dir.path, '.atd'),
    '--automation',
    'full',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout) as Record<string, any>;
  assert.deepEqual(
    (plan['steps'] as Array<Record<string, any>>).map((step) => step['kind']),
    ['first-design', 'automation'],
  );
});

test('plan-workflow rejects change intent without a baseline', async (t) => {
  const dir = await tempDir(t);
  const doc = await makeDoc(dir.path);
  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--doc',
    doc,
    '--root',
    join(dir.path, '.atd'),
    '--intent',
    'change',
    '--json',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /baseline/i);
});

test('plan-workflow writes the plan with --out', async (t) => {
  const dir = await tempDir(t);
  const doc = await makeDoc(dir.path);
  const out = join(dir.path, 'workflow-plan-ir.json');
  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--doc',
    doc,
    '--root',
    join(dir.path, '.atd'),
    '--out',
    out,
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = (await readJson(out)) as Record<string, any>;
  assert.equal(plan['artifact_type'], 'workflow_plan_ir');
  assert.equal(plan['plan_id'], (JSON.parse(result.stdout) as Record<string, any>)['plan_id']);
});
