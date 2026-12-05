import assert from 'node:assert/strict';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { sealAutomationBaseline } from '../automation_baseline.js';
import { loadJson, sha256File, writeJsonAtomic } from '../common.js';
import { verifyLifecycle } from '../lifecycle.js';
import { validateArtifact } from '../validate.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';
import { readJson, repoPath, runCli, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

test('seal writes manifest with code hashes and refuses a second seal', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const baseline = join(run.runDir, 'baseline');
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(existsSync(sealed.manifestPath));
  const manifest = (await readJson(sealed.manifestPath)) as Dict;
  assert.deepEqual(
    validateArtifact(
      manifest,
      repoPath('schemas', 'automation-baseline-manifest.schema.json'),
      repoPath('schemas'),
    ),
    [],
  );
  const codeFiles = manifest['code_files'] as Dict[];
  assert.equal(codeFiles.length > 0, true);
  for (const entry of codeFiles) {
    assert.equal(
      sha256File(join(baseline, String(entry['source_path']))),
      entry['sha256'],
    );
  }
  // 每个文件都进入 files[]，且哈希可复核。
  assert.ok(Array.isArray(manifest['files']));
  assert.ok((manifest['files'] as Dict[]).length >= codeFiles.length);
  assert.throws(
    () => sealAutomationBaseline({ runDir: run.runDir, baselineDir: baseline }),
    /已存在/,
  );
});

test('seal requires the matching gate to pass', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const gatePath = join(run.runDir, 'gates', 'E-G5.json');
  assert.ok(existsSync(gatePath));
  unlinkSync(gatePath);
  assert.throws(
    () =>
      sealAutomationBaseline({
        runDir: run.runDir,
        baselineDir: join(run.runDir, 'baseline'),
      }),
    /E-G5/,
  );
});

test('incremental seal records parent_baseline_id and change_set_hash', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const baseline = join(run.runDir, 'baseline');
  sealAutomationBaseline({ runDir: run.runDir, baselineDir: baseline });

  // 把同一 run 切成 incremental，并写入引用父基线的变更集与 E-C-G5。
  const runPath = join(run.runDir, 'run.json');
  const runJson = loadJson(runPath);
  const capability = runJson['capability_profile'] as Dict;
  const automation = capability['automation'] as Dict;
  automation['scope'] = 'incremental';
  writeJsonAtomic(runPath, runJson);
  writeJsonAtomic(join(run.runDir, 'gates', 'E-C-G4.json'), { status: 'pass' });
  writeJsonAtomic(join(run.runDir, 'gates', 'E-C-G5.json'), { status: 'pass' });
  const changeSetHash = 'sha256:' + 'a'.repeat(64);
  writeJsonAtomic(join(run.runDir, 'artifacts', 'automation-change-set.json'), {
    artifact_type: 'automation_change_set',
    baseline_dir: baseline,
    content_hash: changeSetHash,
  });

  const incrementalDir = join(run.runDir, 'baseline-incremental');
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: incrementalDir,
  });
  assert.equal(sealed.manifest['parent_baseline_id'], baseline);
  assert.equal(sealed.manifest['change_set_hash'], changeSetHash);
});

test('verify-lifecycle checks automation baseline manifest', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const baseline = join(run.runDir, 'baseline');
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: baseline,
  });
  const manifest = sealed.manifest as Dict;
  const codeFiles = manifest['code_files'] as Dict[];
  const target = join(baseline, String(codeFiles[0]['source_path']));

  // 不存在的文件也应被识别。
  const missing = await tempDir(t);
  writeFileSync(target, '# tampered\n', 'utf8');
  const result = verifyLifecycle(run.runDir, { baselineDir: baseline });
  assert.equal(result['status'], 'fail');
  const errors = result['errors'] as string[];
  assert.ok(
    errors.some((error) => error.includes('哈希不匹配')),
    errors.join('; '),
  );

  // 空基线目录：缺 manifest 的既有错误仍然生效。
  const empty = verifyLifecycle(run.runDir, { baselineDir: missing.path });
  assert.ok(
    (empty['errors'] as string[]).some((error) => error.includes('manifest')),
  );
});

test('CLI seal-automation-baseline writes a manifest and reports failures', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const baseline = join(run.runDir, 'baseline');
  const args = [
    'seal-automation-baseline',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    baseline,
    '--json',
  ];
  const first = await runCli(args);
  assert.equal(first.status, 0, first.stderr);
  const output = JSON.parse(first.stdout) as Dict;
  assert.ok(existsSync(String(output['manifest_path'])));

  const second = await runCli(args);
  assert.equal(second.status, 1);
  assert.match(second.stdout, /已存在/);
});
