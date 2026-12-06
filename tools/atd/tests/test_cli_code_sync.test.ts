import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { sha256File } from '../common.js';
import { repoPath, runCli, tempDir } from './helpers.js';

const DESIGN_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'design',
);

interface RunHandle {
  runDir: string;
  codeRoot: string;
}

interface ManifestArtifact {
  path: string;
  content_hash: string;
  status: string;
  updated_by?: string;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function makeRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<RunHandle> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifacts = join(runDir, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(DESIGN_FIXTURES, 'case-ir-basic.json'),
    join(artifacts, 'test-case-ir.json'),
  );
  await copyFile(
    join(DESIGN_FIXTURES, 'interface-ir-orders.json'),
    join(artifacts, 'interface-ir-orders.json'),
  );
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify(
      {
        run_id: 'RUN-AUTO',
        project_id: 'PROJ-1',
        task_id: 'TASK-1',
        phases: {},
        gates: {},
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  return { runDir, codeRoot: join(runDir, 'workspace', 'code') };
}

async function runCliStep(args: string[]): Promise<void> {
  const result = await runCli(args);
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

async function prepare(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<RunHandle> {
  const handle = await makeRun(t);
  await runCliStep([
    'derive-automation-design',
    '--run-dir',
    handle.runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  await runCliStep([
    'plan-automation',
    '--run-dir',
    handle.runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  await runCliStep([
    'scaffold-automation',
    '--run-dir',
    handle.runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  return handle;
}

function testArtifact(manifest: Record<string, unknown>): ManifestArtifact {
  const artifacts = manifest['artifacts'] as ManifestArtifact[];
  const entry = artifacts.find((artifact) =>
    String(artifact.path).startsWith('tests/'),
  );
  assert.ok(entry);
  return entry;
}

test('CLI: scaffold → validate → fill → sync → validate', async (t) => {
  const { runDir, codeRoot } = await prepare(t);
  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  assert.ok(existsSync(manifestPath));

  // 填充前先做一次静态校验，确认骨架可导入。
  const dry = await runCli(['validate-code', '--run-dir', runDir, '--json']);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.equal(
    (JSON.parse(dry.stdout) as Record<string, unknown>)['status'],
    'pass',
  );

  const beforeManifest = await readJson<Record<string, unknown>>(manifestPath);
  const before = testArtifact(beforeManifest);
  // validate-code 通过后清单状态由 scaffolded 推进到 validated。
  assert.equal(before.status, 'validated');
  const target = join(codeRoot, before.path);
  const beforeHash = sha256File(target);
  assert.equal(before.content_hash, beforeHash);

  const source = await readFile(target, 'utf8');
  assert.ok(source.includes('pytest.skip("stub: not implemented")'));
  await writeFile(
    target,
    source.replace(
      '    pytest.skip("stub: not implemented")',
      ['    result = {"ok": True}', '    assert result is not None'].join('\n'),
    ),
    'utf8',
  );

  const sync = await runCli([
    'sync-automation-code',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  const synced = JSON.parse(sync.stdout) as {
    manifestPath: string;
    manifest: Record<string, unknown>;
    updated: number;
    unchanged: number;
  };
  assert.equal(synced.manifestPath, manifestPath);
  assert.ok(synced.updated >= 1);

  const after = testArtifact(synced.manifest);
  assert.equal(after.status, 'generated');
  assert.equal(after.updated_by, 'code-sync');
  assert.equal(after.content_hash, sha256File(target));
  assert.notEqual(after.content_hash, beforeHash);

  const onDisk = await readJson<Record<string, unknown>>(manifestPath);
  assert.deepEqual(
    (onDisk['artifacts'] as ManifestArtifact[]).find(
      (artifact) => artifact.path === before.path,
    ),
    after,
  );

  const validate = await runCli([
    'validate-code',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
  assert.equal(
    (JSON.parse(validate.stdout) as Record<string, unknown>)['status'],
    'pass',
  );

  // 人类可读输出报告更新/未变数量与清单路径。
  const human = await runCli(['sync-automation-code', '--run-dir', runDir]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /更新\s+0\s+个/);
  assert.match(human.stdout, /未变\s+\d+\s+个/);
  assert.ok(human.stdout.includes(manifestPath));
});

test('CLI: sync-automation-code exits 1 when a code file is missing', async (t) => {
  const { runDir, codeRoot } = await prepare(t);
  const manifest = await readJson<Record<string, unknown>>(
    join(runDir, 'artifacts', 'code-manifest.json'),
  );
  const entry = testArtifact(manifest);
  await unlink(join(codeRoot, entry.path));

  const result = await runCli([
    'sync-automation-code',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /运行缺少代码文件/);
});
