import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { sealAutomationBaseline } from '../automation_baseline.js';
import { publishAutomationCode } from '../automation_publish.js';
import { verifyLifecycle } from '../lifecycle.js';
import { validateArtifact } from '../validate.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';
import { repoPath, runCli, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

interface SealedRun {
  runDir: string;
  baselineDir: string;
  targetRoot: string;
  manifest: Dict;
}

/** 走生产封存路径得到 contract scope 基线：证据是 mock，assurance_open=true。 */
async function sealedContractRun(t: TestContext): Promise<SealedRun> {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const baselineDir = join(run.runDir, 'baseline');
  const sealed = sealAutomationBaseline({ runDir: run.runDir, baselineDir });
  return {
    runDir: run.runDir,
    baselineDir,
    targetRoot: join(run.runDir, 'target'),
    manifest: sealed.manifest as Dict,
  };
}

function publishOptions(run: SealedRun): {
  runDir: string;
  baselineDir: string;
  targetRoot: string;
} {
  return {
    runDir: run.runDir,
    baselineDir: run.baselineDir,
    targetRoot: run.targetRoot,
  };
}

function recordSchemaErrors(record: Dict): string[] {
  return validateArtifact(
    record,
    repoPath('schemas', 'publish-record.schema.json'),
    repoPath('schemas'),
  );
}

test('publish then verify-lifecycle passes', async (t) => {
  const run = await sealedContractRun(t);
  // 用一个只有 run.json 的干净 run 目录隔离发布记录的 lifecycle 检查：
  // publish-record.json 必须是 ancillary，不能作为未知状态/缺哈希的产物报错。
  const clean = await tempDir(t);
  mkdirSync(join(clean.path, 'artifacts'), { recursive: true });
  writeFileSync(
    join(clean.path, 'run.json'),
    JSON.stringify({ run_id: 'RUN-DELIVERY', artifacts: [] }),
    'utf8',
  );

  const result = publishAutomationCode({
    runDir: clean.path,
    baselineDir: run.baselineDir,
    targetRoot: run.targetRoot,
    allowContract: true,
  });

  assert.equal(result.record['status'], 'published');
  const verified = verifyLifecycle(clean.path);
  assert.deepEqual(verified.errors, []);
  assert.equal(verified.status, 'pass');
});

test('publish adds no lifecycle errors to the producing run', async (t) => {
  const run = await sealedContractRun(t);
  // 交付夹具里的自动化产物另有 owning 哈希口径与历史欠账；这里锁定的是
  // “发布记录本身不新增错误”，避免把无关的既有错误算到 publish 头上。
  const before = verifyLifecycle(run.runDir);

  publishAutomationCode({
    ...publishOptions(run),
    allowContract: true,
  });

  const after = verifyLifecycle(run.runDir);
  const afterErrors = after.errors as string[];
  assert.deepEqual(afterErrors, before.errors);
  assert.equal(
    afterErrors.some((error) => error.includes('publish-record.json')),
    false,
  );
});

test('contract baseline is blocked by default', async (t) => {
  const run = await sealedContractRun(t);
  assert.equal(run.manifest['assurance_scope'], 'contract');

  assert.throws(
    () => publishAutomationCode(publishOptions(run)),
    /contract/,
  );
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'publish-record.json')),
    false,
  );
  assert.equal(existsSync(run.targetRoot), false);
});

test('explicit allowContract publishes and records contract scope/open', async (t) => {
  const run = await sealedContractRun(t);
  const result = publishAutomationCode({
    ...publishOptions(run),
    allowContract: true,
  });

  assert.equal(result.record['status'], 'published');
  assert.equal(result.record['assurance_scope'], 'contract');
  assert.equal(result.record['assurance_open'], true);
  assert.deepEqual(recordSchemaErrors(result.record), []);
});

test('assurance baseline publishes by default and records a closed assurance', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  const baselineDir = join(run.runDir, 'baseline');
  const sealed = sealAutomationBaseline({ runDir: run.runDir, baselineDir });
  assert.equal(sealed.manifest['assurance_scope'], 'assurance');

  const result = publishAutomationCode({
    runDir: run.runDir,
    baselineDir,
    targetRoot: join(run.runDir, 'target'),
  });

  assert.equal(result.record['status'], 'published');
  assert.equal(result.record['assurance_scope'], 'assurance');
  assert.equal(result.record['assurance_open'], false);
  assert.deepEqual(recordSchemaErrors(result.record), []);
});

test('CLI blocks contract by default and accepts --allow-contract', async (t) => {
  const run = await sealedContractRun(t);

  const blocked = await runCli([
    'publish-automation-code',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    run.baselineDir,
    '--target-root',
    run.targetRoot,
    '--json',
  ]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /contract/);
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'publish-record.json')),
    false,
  );

  const allowed = await runCli([
    'publish-automation-code',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    run.baselineDir,
    '--target-root',
    run.targetRoot,
    '--allow-contract',
    '--json',
  ]);
  assert.equal(allowed.status, 0, allowed.stderr);
  const output = JSON.parse(allowed.stdout) as Dict;
  const record = output['record'] as Dict;
  assert.equal(record['assurance_scope'], 'contract');
  assert.equal(record['assurance_open'], true);
});
