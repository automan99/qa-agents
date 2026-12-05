import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath, runScript } from './helpers.js';

const REFERENCE = repoPath(
  'evaluation',
  'golden-dataset',
  'reference',
  'AUTO-001',
);
const PYTHON = process.env.ATD_PYTEST_PYTHON ?? 'python3';

/** pytest 是否可在 `PYTHON` 下运行；不可用时本文件的所有测试都会跳过。 */
function pytestAvailable(): boolean {
  const result = spawnSync(PYTHON, ['-m', 'pytest', '--version'], {
    encoding: 'utf8',
  });
  return result.error === undefined && result.status === 0;
}

test('AUTO-001 reference executes end to end with real pytest', async (t) => {
  if (!pytestAvailable()) {
    t.skip('pytest not available');
    return;
  }
  const result = await runScript('evaluation/run_automation_golden.ts', [
    '--execute',
    '--python',
    PYTHON,
    '--run-dir',
    REFERENCE,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass');
  assert.deepEqual(report['errors'], []);
  assert.equal(report['execution']['exit_code'], 0);
  assert.equal(report['execution']['summary']['tests'], 2);
  assert.equal(report['execution']['summary']['failures'], 0);
  assert.equal(report['execution']['summary']['errors'], 0);
});

test('real execution leaves the reference workspace untouched', async (t) => {
  if (!pytestAvailable()) {
    t.skip('pytest not available');
    return;
  }
  const result = await runScript('evaluation/run_automation_golden.ts', [
    '--execute',
    '--python',
    PYTHON,
    '--run-dir',
    REFERENCE,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // `--execute` 只写临时副本；参考目录中不应出现 pytest 产物。
  assert.equal(existsSync(join(REFERENCE, 'workspace', 'code', '.pytest_cache')), false);
  assert.equal(existsSync(join(REFERENCE, 'workspace', 'code', '__pycache__')), false);
});
