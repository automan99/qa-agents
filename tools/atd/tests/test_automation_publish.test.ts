import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import { sealAutomationBaseline } from '../automation_baseline.js';
import { publishAutomationCode } from '../automation_publish.js';
import { loadJson, sha256File } from '../common.js';
import { validateArtifact } from '../validate.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';
import { repoPath, runCli, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

interface SealedFixture {
  runDir: string;
  baselineDir: string;
  targetRoot: string;
  codeFiles: Dict[];
  recordSchemaErrors: (record: Dict) => string[];
}

async function sealedFixture(t: Parameters<typeof buildDeliveryRun>[0]): Promise<SealedFixture> {
  // 发布复制语义用默认放行的 assurance 基线；contract 基线的显式放行由
  // test_automation_publish_lifecycle.test.ts 覆盖。
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const baselineDir = join(run.runDir, 'baseline');
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir,
  });
  const manifest = sealed.manifest as Dict;
  return {
    runDir: run.runDir,
    baselineDir,
    targetRoot: join(run.runDir, 'target'),
    codeFiles: (manifest['code_files'] as Dict[]) ?? [],
    recordSchemaErrors: (record: Dict) =>
      validateArtifact(
        record,
        repoPath('schemas', 'publish-record.schema.json'),
        repoPath('schemas'),
      ),
  };
}

test('publish copies new files and records hashes', async (t) => {
  const fixture = await sealedFixture(t);
  const result = publishAutomationCode({
    runDir: fixture.runDir,
    baselineDir: fixture.baselineDir,
    targetRoot: fixture.targetRoot,
  });

  assert.equal(result.record['status'], 'published');
  assert.ok(existsSync(result.recordPath));
  assert.deepEqual(loadJson(result.recordPath), result.record);

  const files = result.record['files'] as Dict[];
  assert.equal(files.length, fixture.codeFiles.length);
  assert.ok(files.length > 0);
  for (const entry of files) {
    assert.equal(entry['action'], 'copied');
    assert.equal(sha256File(String(entry['target'])), entry['target_hash']);
    assert.equal(sha256File(String(entry['source'])), entry['source_hash']);
    assert.ok(existsSync(String(entry['target'])));
  }
  assert.deepEqual(fixture.recordSchemaErrors(result.record), []);
});

test('publish refuses to overwrite a different file without force', async (t) => {
  const fixture = await sealedFixture(t);
  const first = fixture.codeFiles[0];
  const targetPath = resolve(fixture.targetRoot, String(first['path']));
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, 'stale target bytes\n', 'utf8');

  const result = publishAutomationCode({
    runDir: fixture.runDir,
    baselineDir: fixture.baselineDir,
    targetRoot: fixture.targetRoot,
  });

  assert.equal(result.record['status'], 'publish_failed');
  assert.equal(typeof result.record['error'], 'string');
  assert.ok(String(result.record['error']).length > 0);

  const files = result.record['files'] as Dict[];
  const failed = files.find((entry) => entry['action'] === 'failed');
  assert.ok(failed, 'expected a failed file entry');
  assert.equal(failed['target'], targetPath);
  assert.equal(failed['target_hash'], sha256File(targetPath));
  // 失败文件保持原字节，且失败后停止，不再复制后续文件。
  assert.equal(readFileSync(targetPath, 'utf8'), 'stale target bytes\n');
  assert.equal(files.length, 1);

  assert.deepEqual(fixture.recordSchemaErrors(result.record), []);
});

test('publish --force overwrites and records overwritten', async (t) => {
  const fixture = await sealedFixture(t);
  const first = fixture.codeFiles[0];
  const targetPath = resolve(fixture.targetRoot, String(first['path']));
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, 'stale target bytes\n', 'utf8');

  const result = publishAutomationCode({
    runDir: fixture.runDir,
    baselineDir: fixture.baselineDir,
    targetRoot: fixture.targetRoot,
    force: true,
  });

  assert.equal(result.record['status'], 'published');
  const files = result.record['files'] as Dict[];
  assert.equal(
    files.filter((entry) => entry['action'] === 'overwritten').length,
    1,
  );
  const entry = files.find((row) => row['target'] === targetPath);
  assert.ok(entry);
  assert.equal(entry['action'], 'overwritten');
  assert.equal(entry['target_hash'], String(first['sha256']));
  assert.equal(sha256File(targetPath), String(first['sha256']));
  assert.equal(
    readFileSync(targetPath, 'utf8'),
    readFileSync(join(fixture.baselineDir, String(first['source_path'])), 'utf8'),
  );
});

test('publish --dry-run writes no target files', async (t) => {
  const fixture = await sealedFixture(t);
  const result = publishAutomationCode({
    runDir: fixture.runDir,
    baselineDir: fixture.baselineDir,
    targetRoot: fixture.targetRoot,
    dryRun: true,
  });

  assert.equal(result.record['status'], 'published');
  assert.equal(existsSync(fixture.targetRoot), false);
  const files = result.record['files'] as Dict[];
  assert.equal(files.length, fixture.codeFiles.length);
  for (const entry of files) {
    assert.equal(entry['action'], 'copied');
    assert.equal(entry['target_hash'], null);
    assert.equal(existsSync(String(entry['target'])), false);
  }
  assert.deepEqual(fixture.recordSchemaErrors(result.record), []);
});

test('publish rejects target outside ATD_ALLOWED_ROOTS', async (t) => {
  const fixture = await sealedFixture(t);
  const outside = await tempDir(t);
  const previous = process.env.ATD_ALLOWED_ROOTS;
  process.env.ATD_ALLOWED_ROOTS = fixture.runDir;
  t.after(() => {
    if (previous === undefined) delete process.env.ATD_ALLOWED_ROOTS;
    else process.env.ATD_ALLOWED_ROOTS = previous;
  });

  assert.throws(
    () =>
      publishAutomationCode({
        runDir: fixture.runDir,
        baselineDir: fixture.baselineDir,
        targetRoot: join(outside.path, 'repo'),
      }),
    /target_root/,
  );
  assert.equal(existsSync(join(outside.path, 'repo')), false);
});

test('publish verifies baseline hashes before copying', async (t) => {
  const fixture = await sealedFixture(t);
  const first = fixture.codeFiles[0];
  writeFileSync(
    join(fixture.baselineDir, String(first['source_path'])),
    '# tampered baseline\n',
    'utf8',
  );

  assert.throws(
    () =>
      publishAutomationCode({
        runDir: fixture.runDir,
        baselineDir: fixture.baselineDir,
        targetRoot: fixture.targetRoot,
      }),
    /哈希不匹配/,
  );
  assert.equal(existsSync(fixture.targetRoot), false);
});

test('CLI publish-automation-code writes a record and reports status', async (t) => {
  const fixture = await sealedFixture(t);
  const result = await runCli([
    'publish-automation-code',
    '--run-dir',
    fixture.runDir,
    '--baseline-dir',
    fixture.baselineDir,
    '--target-root',
    fixture.targetRoot,
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as Dict;
  assert.ok(existsSync(String(output['record_path'])));
  const record = output['record'] as Dict;
  assert.equal(record['status'], 'published');
  assert.equal((record['files'] as Dict[]).length, fixture.codeFiles.length);
});

test('validate --run-dir accepts the published record artifact', async (t) => {
  const fixture = await sealedFixture(t);
  const result = publishAutomationCode({
    runDir: fixture.runDir,
    baselineDir: fixture.baselineDir,
    targetRoot: fixture.targetRoot,
  });

  // 发布记录落在 artifacts/ 下；同一 run 的 validate 不能把它当作未知类型。
  // （夹具的既有产物另有 schema 问题，故这里只断言记录本身不在错误里。）
  const sameRun = await runCli(['validate', '--run-dir', fixture.runDir]);
  assert.doesNotMatch(
    sameRun.stdout,
    /publish-record\.json：未知的 artifact_type/,
  );
  assert.doesNotMatch(sameRun.stdout, /未知的 artifact_type：publish_record/);

  // 隔离到一个只含发布记录的 run：同一 CLI 校验路径必须 exit 0 且识别 schema。
  const isolated = await tempDir(t);
  mkdirSync(join(isolated.path, 'artifacts'), { recursive: true });
  copyFileSync(
    result.recordPath,
    join(isolated.path, 'artifacts', 'publish-record.json'),
  );
  const clean = await runCli(['validate', '--run-dir', isolated.path]);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.doesNotMatch(clean.stdout, /未知的 artifact_type/);
  assert.match(clean.stdout, /已校验 1 个产物/);
});
