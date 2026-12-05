import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { planAutomation } from '../automation_plan.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'plan',
);
const SCHEMAS = repoPath('schemas');

async function makeRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<string> {
  const dir = await tempDir(t);
  const artifacts = join(dir.path, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(FIXTURES, 'automation-design-ir.json'),
    join(artifacts, 'automation-design-ir.json'),
  );
  await copyFile(
    join(FIXTURES, 'test-case-ir.json'),
    join(artifacts, 'test-case-ir.json'),
  );
  return dir.path;
}

function itemsOf(plan: Record<string, unknown>): Array<Record<string, any>> {
  return plan['items'] as Array<Record<string, any>>;
}

test('plan produces deterministic items, shards, and code artifact paths', async (t) => {
  const runDir = await makeRun(t);
  const first = planAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  const second = planAutomation({ runDir, projectId: 'P1', taskId: 'T1' });

  assert.deepEqual(first.plan['items'], second.plan['items']);
  assert.deepEqual(first.plan['shards'], second.plan['shards']);
  assert.equal(first.plan['code_root'], 'workspace/code');
  assert.equal(first.plan['target_root'], null);

  const items = itemsOf(first.plan);
  assert.equal(items.length, 5);
  const byId = new Map(items.map((item) => [item['case_id'], item]));

  assert.equal(
    byId.get('TC-ORDER-001')?.['code_artifact'],
    'tests/order/test_tc_order_001.py',
  );
  assert.equal(byId.get('TC-ORDER-001')?.['shard_id'], 'shard-003');
  assert.equal(
    byId.get('TC-ORDER-002')?.['target_path'],
    'tests/order/test_tc_order_002.py',
  );
  assert.equal(
    byId.get('TC-ORDER-003')?.['code_artifact'],
    'tests/mcp_tools/test_tc_order_003.py',
  );
  assert.equal(
    byId.get('TC-DESK-001')?.['code_artifact'],
    'tests/desktop_app/test_tc_desk_001.py',
  );
  assert.equal(byId.get('TC-DESK-001')?.['shard_id'], 'shard-001');

  assert.deepEqual(byId.get('TC-ORDER-002')?.['keyword_ids'], ['KW-order-create']);
  assert.deepEqual(byId.get('TC-ORDER-003')?.['keyword_ids'], ['KW-mcp-run']);
  assert.deepEqual(byId.get('TC-ORDER-001')?.['keyword_ids'], []);
  assert.deepEqual(byId.get('TC-ORDER-001')?.['depends_on'], []);
  assert.equal(byId.get('TC-ORDER-001')?.['automation_disposition'], 'auto');
  assert.equal(byId.get('TC-ORDER-004')?.['automation_disposition'], 'manual');

  const shards = first.plan['shards'] as Array<Record<string, any>>;
  assert.deepEqual(
    shards.map((shard) => [shard['shard_id'], shard['module']]),
    [
      ['shard-001', 'desktop_app'],
      ['shard-002', 'mcp_tools'],
      ['shard-003', 'order'],
      ['shard-004', 'report'],
    ],
  );
  assert.deepEqual(shards[2]['case_ids'], ['TC-ORDER-001', 'TC-ORDER-002']);
  assert.equal(shards[2]['env_type'], 'default');
});

test('plan infers scenes from case text', async (t) => {
  const runDir = await makeRun(t);
  const { plan } = planAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  const byId = new Map(itemsOf(plan).map((item) => [item['case_id'], item]));

  assert.deepEqual(byId.get('TC-ORDER-001')?.['scenes'], ['browser']);
  assert.deepEqual(byId.get('TC-ORDER-002')?.['scenes'], ['common']);
  assert.deepEqual(byId.get('TC-ORDER-003')?.['scenes'], ['mcp']);
  assert.deepEqual(byId.get('TC-ORDER-004')?.['scenes'], ['common']);
  assert.deepEqual(byId.get('TC-DESK-001')?.['scenes'], ['desktop']);
});

test('plan rejects a code root outside the run directory', async (t) => {
  const runDir = await makeRun(t);
  assert.throws(
    () =>
      planAutomation({
        runDir,
        projectId: 'P1',
        codeRoot: join(runDir, '..', 'outside-code'),
      }),
    (error: Error) => error.name === 'ValueError' && /codeRoot/.test(error.message),
  );
});

test('plan validates against the automation plan schema', async (t) => {
  const runDir = await makeRun(t);
  const { plan } = planAutomation({
    runDir,
    projectId: 'P1',
    taskId: 'T1',
    envType: 'order-test',
    testbed: 'tb-order-01',
  });

  const errors = validateArtifact(
    plan,
    join(SCHEMAS, 'automation-plan-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
  const items = itemsOf(plan);
  assert.equal(items[0]['env_type'], 'order-test');
  assert.equal(items[0]['testbed'], 'tb-order-01');
});

test('plan content hash is stable across runs', async (t) => {
  const runDir = await makeRun(t);
  const first = planAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  const second = planAutomation({ runDir, projectId: 'P1', taskId: 'T1' });

  assert.match(String(first.plan['content_hash']), /^sha256:[a-f0-9]{64}$/);
  assert.equal(first.plan['content_hash'], second.plan['content_hash']);

  const strip = (plan: Record<string, unknown>): Record<string, unknown> => {
    const { created_at: _createdAt, ...rest } = plan;
    return rest;
  };
  assert.deepEqual(strip(first.plan), strip(second.plan));
});
