import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { planAutomation } from '../automation_plan.js';
import { scaffoldAutomation } from '../automation_scaffold.js';
import { sha256File } from '../common.js';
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

interface RunContext {
  runDir: string;
  codeRoot: string;
  planItems: Array<Record<string, any>>;
}

async function makeRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<RunContext> {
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

  const { plan } = planAutomation({
    runDir: dir.path,
    projectId: 'P1',
    taskId: 'T1',
  });
  return {
    runDir: dir.path,
    codeRoot: join(dir.path, 'workspace', 'code'),
    planItems: plan['items'] as Array<Record<string, any>>,
  };
}

test('scaffold writes one test file per item plus conftest and a matching manifest', async (t) => {
  const { runDir, codeRoot, planItems } = await makeRun(t);
  const result = scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  const manifest = result.manifest as Record<string, any>;
  const artifacts = manifest['artifacts'] as Array<Record<string, any>>;

  assert.equal(manifest['artifact_type'], 'code_manifest');
  assert.equal(manifest['code_root'], 'workspace/code');
  assert.equal(artifacts.length, planItems.length + 1);

  const byPath = new Map(artifacts.map((entry) => [entry['path'], entry]));
  assert.ok(byPath.has('conftest.py'));
  assert.equal(byPath.get('conftest.py')?.['source_case_ids'].length, 0);
  assert.ok(existsSync(join(codeRoot, 'conftest.py')));

  for (const item of planItems) {
    const artifactPath = String(item['code_artifact']);
    const entry = byPath.get(artifactPath);
    assert.ok(entry, `manifest missing ${artifactPath}`);
    const absolute = join(codeRoot, artifactPath);
    assert.ok(existsSync(absolute), `missing ${absolute}`);
    assert.ok(result.files.includes(absolute));
    assert.equal(entry['content_hash'], sha256File(absolute));
    assert.equal(entry['language'], 'python');
    assert.equal(entry['framework'], 'pytest');
    assert.equal(entry['status'], 'scaffolded');
    assert.deepEqual(entry['source_case_ids'], [item['case_id']]);
    assert.deepEqual(entry['keyword_ids'], item['keyword_ids']);
    assert.deepEqual(entry['dependencies'], []);
    assert.deepEqual(entry['generated_by'], {
      agent_id: 'automation-scaffold',
      run_id: null,
    });
  }
});

test('scaffolded tests carry case metadata and a skip stub', async (t) => {
  const { runDir, codeRoot } = await makeRun(t);
  scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });

  const source = await readFile(
    join(codeRoot, 'tests', 'order', 'test_tc_order_001.py'),
    'utf8',
  );
  assert.ok(source.includes('@case('));
  assert.ok(source.includes('case_id="TC-ORDER-001"'));
  assert.ok(source.includes('title="浏览器提交订单"'));
  assert.ok(source.includes('priority="P0"'));
  assert.ok(source.includes('obligation_ids=["COB-ORDER-001"]'));
  assert.ok(source.includes('def test_tc_order_001():'));
  assert.ok(source.includes('pytest.skip("stub: not implemented")'));

  const mcpSource = await readFile(
    join(codeRoot, 'tests', 'mcp_tools', 'test_tc_order_003.py'),
    'utf8',
  );
  assert.ok(mcpSource.includes('keyword_ids=["KW-mcp-run"]'));

  const conftest = await readFile(join(codeRoot, 'conftest.py'), 'utf8');
  assert.ok(!conftest.includes('import pytest'));
  assert.ok(conftest.includes('class CaseMeta'));
  assert.ok(conftest.includes('def case(**kwargs):'));
});

test('scaffold re-runs are idempotent', async (t) => {
  const { runDir, codeRoot, planItems } = await makeRun(t);
  const first = scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  const firstContents = new Map<string, string>();
  for (const file of first.files) {
    firstContents.set(file, await readFile(file, 'utf8'));
  }
  const firstArtifacts = JSON.parse(
    JSON.stringify((first.manifest as Record<string, any>)['artifacts']),
  ) as Array<Record<string, any>>;

  const second = scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  for (const file of second.files) {
    assert.equal(await readFile(file, 'utf8'), firstContents.get(file));
  }
  assert.deepEqual(
    (second.manifest as Record<string, any>)['artifacts'],
    firstArtifacts,
  );
  assert.equal(
    (second.manifest as Record<string, any>)['content_hash'],
    (first.manifest as Record<string, any>)['content_hash'],
  );

  // 旧计划项仍在磁盘上，且文件数量与计划一致。
  assert.equal(second.files.length, planItems.length + 1);
  assert.ok(existsSync(join(codeRoot, 'tests', 'order', 'test_tc_order_001.py')));
});

test('code manifest validates against the schema', async (t) => {
  const { runDir } = await makeRun(t);
  const { manifest } = scaffoldAutomation({
    runDir,
    projectId: 'P1',
    taskId: 'T1',
  });

  const errors = validateArtifact(
    manifest,
    join(SCHEMAS, 'code-manifest.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
});

test('scaffold rejects a code root outside the run directory', async (t) => {
  const { runDir } = await makeRun(t);
  assert.throws(
    () =>
      scaffoldAutomation({
        runDir,
        projectId: 'P1',
        codeRoot: join(runDir, '..', 'outside-code'),
      }),
    (error: Error) => error.name === 'ValueError' && /codeRoot/.test(error.message),
  );
});

test('generated Python contains no absolute paths or timestamps', async (t) => {
  const { runDir } = await makeRun(t);
  const result = scaffoldAutomation({
    runDir,
    projectId: 'P1',
    taskId: 'T1',
  });

  const timestamp = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
  for (const file of result.files) {
    const source = await readFile(file, 'utf8');
    assert.ok(!source.includes(runDir), `${file} contains the run directory`);
    assert.ok(!source.includes(tmpdir()), `${file} contains the temp root`);
    assert.ok(!timestamp.test(source), `${file} contains a timestamp`);
    assert.ok(!source.includes('/home/'), `${file} contains a home path`);
  }
});
