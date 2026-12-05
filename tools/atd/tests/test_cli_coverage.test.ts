import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { repoPath, runCli, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

const COVERAGE_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'coverage',
);

/** 最小运行目录：直接把覆盖台账所需的基准产物复制到 artifacts/。 */
async function makeRun(t: TestContext): Promise<string> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await cp(COVERAGE_FIXTURES, join(runDir, 'artifacts'), { recursive: true });
  return runDir;
}

function coveragePath(runDir: string): string {
  return join(runDir, 'artifacts', 'automation-coverage-ir.json');
}

test('build-automation-coverage writes the coverage artifact', async (t) => {
  const runDir = await makeRun(t);
  const result = await runCli([
    'build-automation-coverage',
    '--run-dir',
    runDir,
    '--json',
  ]);

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const reportPath = coveragePath(runDir);
  assert.ok(existsSync(reportPath), reportPath);

  const payload = JSON.parse(result.stdout) as Dict;
  assert.equal(payload['report_path'], reportPath);
  const summary = payload['summary'] as Dict;
  assert.equal(summary['total'], 2);
  assert.equal(summary['designed'], 1);
  assert.equal(summary['automated'], 1);
  assert.equal(summary['verified'], 1);

  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Dict;
  assert.equal(report['artifact_type'], 'automation_coverage_ir');
  assert.equal((report['summary'] as Dict)['total'], 2);
});

test('build-automation-coverage fails when a required artifact is missing', async (t) => {
  const runDir = await makeRun(t);
  await rm(join(runDir, 'artifacts', 'automation-design-ir.json'), {
    force: true,
  });

  const result = await runCli([
    'build-automation-coverage',
    '--run-dir',
    runDir,
  ]);

  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.ok(result.stderr.includes('缺少必需输入'), result.stderr);
  assert.equal(existsSync(coveragePath(runDir)), false);
});

test('validate --run-dir accepts automation_coverage_ir', async (t) => {
  const runDir = await makeRun(t);
  const built = await runCli([
    'build-automation-coverage',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);

  // 只放覆盖台账，避免其他 fixture 的 schema 差异干扰本用例。
  const dir = await tempDir(t);
  const validateRun = join(dir.path, 'validate-run');
  await mkdir(join(validateRun, 'artifacts'), { recursive: true });
  await writeFile(
    join(validateRun, 'artifacts', 'automation-coverage-ir.json'),
    await readFile(coveragePath(runDir), 'utf8'),
    'utf8',
  );

  const result = await runCli(['validate', '--run-dir', validateRun]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.ok(result.stdout.includes('已校验 1 个产物'), result.stdout);
});
