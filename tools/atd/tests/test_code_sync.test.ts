import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { planAutomation } from '../automation_plan.js';
import { scaffoldAutomation } from '../automation_scaffold.js';
import { syncAutomationCode } from '../code_sync.js';
import { sha256File } from '../common.js';
import { repoPath, tempDir } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'plan',
);

interface ManifestArtifact {
  path: string;
  content_hash: string;
  status: string;
  updated_by?: string;
  source_case_ids: string[];
  keyword_ids: string[];
  dependencies: unknown[];
  generated_by: Record<string, unknown>;
}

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

function artifactsOf(manifest: Record<string, unknown>): ManifestArtifact[] {
  return manifest['artifacts'] as ManifestArtifact[];
}

function findArtifact(
  manifest: Record<string, unknown>,
  path: string,
): ManifestArtifact {
  const entry = artifactsOf(manifest).find((item) => item.path === path);
  assert.ok(entry, `manifest missing ${path}`);
  return entry;
}

const IMPLEMENTED_BODY = [
  '    result = {"ok": True}',
  '    assert result is not None',
].join('\n');

test('sync after scaffold marks stubs scaffolded and preserves hashes', async (t) => {
  const { runDir, codeRoot, planItems } = await makeRun(t);
  scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });

  const result = syncAutomationCode({ runDir });

  assert.equal(
    result.manifestPath,
    join(runDir, 'artifacts', 'code-manifest.json'),
  );
  for (const item of planItems) {
    const artifactPath = String(item['code_artifact']);
    const entry = findArtifact(result.manifest, artifactPath);
    assert.equal(entry.status, 'scaffolded');
    assert.equal(entry.content_hash, sha256File(join(codeRoot, artifactPath)));
    assert.equal(entry.updated_by, 'code-sync');
    assert.deepEqual(entry.source_case_ids, [item['case_id']]);
    assert.deepEqual(entry.keyword_ids, item['keyword_ids']);
    assert.deepEqual(entry.dependencies, []);
  }

  // conftest.py 没有 stub，按规则成为 generated。
  const conftest = findArtifact(result.manifest, 'conftest.py');
  assert.equal(conftest.status, 'generated');
  assert.equal(conftest.content_hash, sha256File(join(codeRoot, 'conftest.py')));

  // 只有 conftest 的状态从 scaffolded 变成 generated。
  assert.equal(result.updated, 1);
  assert.equal(result.unchanged, planItems.length);
});

test('editing a stub updates its hash and status to generated', async (t) => {
  const { runDir, codeRoot, planItems } = await makeRun(t);
  scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  const first = syncAutomationCode({ runDir });

  const artifactPath = String(planItems[0]['code_artifact']);
  const target = join(codeRoot, artifactPath);
  const before = findArtifact(first.manifest, artifactPath);

  const source = readFileSync(target, 'utf8');
  assert.ok(source.includes('pytest.skip("stub: not implemented")'));
  writeFileSync(
    target,
    source.replace(
      '    pytest.skip("stub: not implemented")',
      IMPLEMENTED_BODY,
    ),
    'utf8',
  );

  const second = syncAutomationCode({ runDir });
  const after = findArtifact(second.manifest, artifactPath);

  assert.equal(second.updated, 1);
  assert.equal(second.unchanged, planItems.length);
  assert.equal(after.status, 'generated');
  assert.equal(after.content_hash, sha256File(target));
  assert.notEqual(after.content_hash, before.content_hash);
  assert.equal(after.updated_by, 'code-sync');
  // 稳定的追踪字段不变。
  assert.deepEqual(after.source_case_ids, before.source_case_ids);
  assert.deepEqual(after.keyword_ids, before.keyword_ids);
  assert.deepEqual(after.dependencies, before.dependencies);
  assert.deepEqual(after.generated_by, before.generated_by);

  const onDisk = JSON.parse(
    readFileSync(join(runDir, 'artifacts', 'code-manifest.json'), 'utf8'),
  ) as Record<string, unknown>;
  assert.deepEqual(findArtifact(onDisk, artifactPath), after);
});

test('re-sync is idempotent', async (t) => {
  const { runDir, planItems } = await makeRun(t);
  scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });

  const first = syncAutomationCode({ runDir });
  const second = syncAutomationCode({ runDir });
  const third = syncAutomationCode({ runDir });

  assert.equal(second.updated, 0);
  assert.equal(second.unchanged, planItems.length + 1);
  assert.equal(third.updated, 0);
  assert.deepEqual(artifactsOf(third.manifest), artifactsOf(second.manifest));
  assert.equal(
    second.manifest['content_hash'],
    first.manifest['content_hash'],
  );
  assert.equal(
    third.manifest['content_hash'],
    second.manifest['content_hash'],
  );
});

test('a missing code file raises a ValueError', async (t) => {
  const { runDir, codeRoot, planItems } = await makeRun(t);
  scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  syncAutomationCode({ runDir });

  const artifactPath = String(planItems[0]['code_artifact']);
  await unlink(join(codeRoot, artifactPath));

  assert.throws(
    () => syncAutomationCode({ runDir }),
    (error: Error) =>
      error.name === 'ValueError' &&
      error.message.includes(`运行缺少代码文件：${artifactPath}`),
  );
});

test('an artifact path outside codeRoot is rejected', async (t) => {
  const { runDir } = await makeRun(t);
  scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });

  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
    string,
    any
  >;
  manifest['artifacts'][0]['path'] = '../escape.py';
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  assert.throws(
    () => syncAutomationCode({ runDir }),
    (error: Error) =>
      error.name === 'ValueError' && /codeRoot/.test(error.message),
  );
});

test('manifest content_hash excludes timestamps', async (t) => {
  const { runDir } = await makeRun(t);
  scaffoldAutomation({ runDir, projectId: 'P1', taskId: 'T1' });
  const first = syncAutomationCode({ runDir });
  const firstHash = first.manifest['content_hash'];

  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
    string,
    any
  >;
  manifest['created_at'] = '2000-01-01T00:00:00Z';
  manifest['generated_at'] = '2000-01-01T00:00:00Z';
  manifest['synced_at'] = '2000-01-01T00:00:00Z';
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const second = syncAutomationCode({ runDir });
  assert.equal(second.updated, 0);
  assert.equal(second.manifest['content_hash'], firstHash);
});
