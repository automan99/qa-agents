import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { sealAutomationBaseline } from '../automation_baseline.js';
import { publishAutomationCode } from '../automation_publish.js';
import { readEvents } from '../audit.js';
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

/** 直接改写封存 manifest 的 assurance 字段，模拟被篡改/伪造的基线。 */
function rewriteBaselineManifest(
  run: SealedRun,
  mutate: (manifest: Dict) => void,
): void {
  const path = join(run.baselineDir, 'automation-baseline-manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Dict;
  mutate(manifest);
  writeFileSync(path, JSON.stringify(manifest), 'utf8');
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

test('verify-lifecycle checks approved automation artifacts with owning hashes', async (t) => {
  // 审批后的 code-manifest / execution-report / coverage 使用 owning 哈希口径，
  // 且已登记 run.json 台账；通用信封校验会把它们误报为哈希不匹配或缺少记录。
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const verified = verifyLifecycle(run.runDir);
  const errors = verified.errors as string[];
  for (const name of [
    'code-manifest.json',
    'execution-report-ir.json',
    'automation-review-report.json',
    'automation-coverage-ir.json',
    'code-validation-report.json',
  ]) {
    assert.equal(
      errors.some((error) => error.includes(name)),
      false,
      `${name}: ${errors.join('; ')}`,
    );
  }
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

test('blocked contract publish writes an audit refusal and no target files', async (t) => {
  const run = await sealedContractRun(t);

  assert.throws(
    () => publishAutomationCode(publishOptions(run)),
    /contract/,
  );

  const refusal = readEvents(run.runDir).find(
    (event) => event['event'] === 'automation_publish_refused',
  );
  assert.ok(refusal, 'blocked publish must leave an audit refusal record');
  assert.equal(refusal['target_writes'], false);
  assert.match(String(refusal['reason']), /contract/);
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'publish-record.json')),
    false,
  );
  assert.equal(existsSync(run.targetRoot), false);
});

test('contract scope cannot be closed by assurance_open:false', async (t) => {
  const run = await sealedContractRun(t);
  rewriteBaselineManifest(run, (manifest) => {
    manifest['assurance_scope'] = 'contract';
    manifest['assurance_open'] = false;
  });

  // contract 基线永远是 open；伪造 assurance_open:false 不能绕过守卫。
  assert.throws(
    () => publishAutomationCode(publishOptions(run)),
    /contract/,
  );
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'publish-record.json')),
    false,
  );
});

test('unrecognized assurance_scope fails closed', async (t) => {
  const run = await sealedContractRun(t);
  rewriteBaselineManifest(run, (manifest) => {
    manifest['assurance_scope'] = 'assurance-typo';
  });

  // 拼写错误不能静默落回 assurance 而放行发布。
  assert.throws(
    () => publishAutomationCode(publishOptions(run)),
    /assurance_scope/,
  );
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'publish-record.json')),
    false,
  );
});

test('legacy publish record without scope/open still validates', () => {
  // scope/open 是新增审计字段，但保持 schema_version 1.0 的旧记录仍然合法。
  assert.deepEqual(
    recordSchemaErrors({
      artifact_type: 'publish_record',
      schema_version: '1.0',
      run_id: 'RUN-LEGACY',
      baseline_id: 'BASELINE-LEGACY',
      target_root: '/tmp/repo',
      published_at: '2026-12-05T00:00:00Z',
      published_by: 'operator',
      status: 'published',
      files: [],
    }),
    [],
  );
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
