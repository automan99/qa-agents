import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { appendFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { runConformance } from '../../../conformance/run_conformance.js';
import { evaluateSample } from '../../../evaluation/run_golden_eval.js';
import { sealAutomationBaseline } from '../automation_baseline.js';
import { loadJson, sha256File } from '../common.js';
import { verifyLifecycle } from '../lifecycle.js';
import { safeJoinWithin } from '../security.js';
import { repoPath, runScript, tempDir } from './helpers.js';

type Dict = Record<string, any>;

const REFERENCE = repoPath(
  'evaluation',
  'golden-dataset',
  'automation',
  'reference',
  'AUTO-001',
);
const THRESHOLDS = JSON.parse(
  readFileSync(repoPath('evaluation', 'thresholds.json'), 'utf8'),
) as Dict;

/**
 * 模拟生产封存：基线 manifest 与基线文件写到 run 目录之外的 baselineDir，
 * run 目录本身不再携带 `automation-baseline-manifest.json`。
 */
async function productionSealedRun(
  t: {
    after: (fn: () => void | Promise<void>) => void;
  },
  runRelative = 'run',
): Promise<{ rootDir: string; runDir: string; baselineDir: string }> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, runRelative);
  await cp(REFERENCE, runDir, { recursive: true });
  rmSync(join(runDir, 'automation-baseline-manifest.json'));
  const baselineDir = join(dir.path, 'baseline');
  sealAutomationBaseline({ runDir, baselineDir, gate: 'E-G5' });
  return { rootDir: dir.path, runDir, baselineDir };
}

function tamperBaseline(
  baselineDir: string,
  mutate: (manifest: Dict) => void,
): void {
  const path = join(baselineDir, 'automation-baseline-manifest.json');
  const manifest = loadJson(path) as Dict;
  mutate(manifest);
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

test('golden eval and conformance accept a baseline dir outside the run', async (t) => {
  const run = await productionSealedRun(t);

  // run 目录没有 manifest：默认解析必须失败，证明显式 baselineDir 是必要的。
  const withoutBaseline = evaluateSample(
    'AUTO-001',
    run.runDir,
    THRESHOLDS,
    'automation',
  );
  assert.equal(withoutBaseline['status'], 'fail');
  assert.ok(
    (withoutBaseline['errors'] as string[]).includes(
      'missing automation-baseline-manifest.json',
    ),
    (withoutBaseline['errors'] as string[]).join('; '),
  );

  const result = evaluateSample(
    'AUTO-001',
    run.runDir,
    THRESHOLDS,
    'automation',
    { baselineDir: run.baselineDir },
  );
  assert.equal(
    result['status'],
    'pass',
    (result['errors'] as string[]).join('; '),
  );

  const report = runConformance(run.runDir, {
    baselineDir: run.baselineDir,
  });
  assert.deepEqual(
    report['problems'],
    [],
    (report['problems'] as string[]).join('; '),
  );
});

test('conformance CLI accepts --baseline-dir outside the run', async (t) => {
  const run = await productionSealedRun(t);
  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    run.baselineDir,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout) as Dict;
  assert.deepEqual(report['problems'], []);
});

test('golden eval CLI accepts --baseline-dir outside the run', async (t) => {
  const run = await productionSealedRun(t, join('runs', 'AUTO-001'));
  const result = await runScript('evaluation/run_golden_eval.ts', [
    '--runs-root',
    join(run.rootDir, 'runs'),
    '--sample',
    'AUTO-001',
    '--baseline-dir',
    run.baselineDir,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout) as Dict;
  assert.equal(
    report['status'],
    'pass',
    JSON.stringify(report['errors']),
  );
});

test('sealed baseline checks hash the run, not the sealed copy (co-tamper)', async (t) => {
  const run = await productionSealedRun(t);
  const relative = 'tests/orders/test_tc_auto_001.py';
  const codeFile = join(run.runDir, 'workspace', 'code', relative);
  await appendFile(codeFile, '\n# coordinated tamper after seal\n', 'utf8');

  // 协同篡改：同步改写运行代码清单的 content_hash，单看运行清单会自洽；
  // 只有把封存 baseline manifest 的哈希与 run 目录的实际文件比对才能发现。
  const manifestPath = join(run.runDir, 'artifacts', 'code-manifest.json');
  const manifest = loadJson(manifestPath) as Dict;
  const entry = (manifest['artifacts'] as Dict[]).find(
    (item) => item['path'] === relative,
  );
  assert.ok(entry, 'fixture must contain the tampered code artifact');
  entry['content_hash'] = sha256File(codeFile);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const result = evaluateSample(
    'AUTO-001',
    run.runDir,
    THRESHOLDS,
    'automation',
    { baselineDir: run.baselineDir },
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).includes(
      `baseline code hash mismatch: ${relative}`,
    ),
    (result['errors'] as string[]).join('; '),
  );

  const report = runConformance(run.runDir, {
    baselineDir: run.baselineDir,
  });
  assert.ok(
    (report['problems'] as string[]).includes(
      `automation: baseline code hash mismatch: ${relative}`,
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('baseline manifest files[] entries with .. are rejected', async (t) => {
  const run = await productionSealedRun(t);
  tamperBaseline(run.baselineDir, (manifest) => {
    (manifest['files'] as Dict[])[0]['path'] = '../outside.json';
  });

  const result = evaluateSample(
    'AUTO-001',
    run.runDir,
    THRESHOLDS,
    'automation',
    { baselineDir: run.baselineDir },
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) =>
      error.includes('baseline file path escapes run dir: ../outside.json'),
    ),
    (result['errors'] as string[]).join('; '),
  );

  const report = runConformance(run.runDir, {
    baselineDir: run.baselineDir,
  });
  assert.notEqual(
    (report['problems'] as string[]).length,
    0,
  );
  assert.ok(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('baseline file path escapes run dir: ../outside.json'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('baseline manifest absolute files[] entries are rejected', async (t) => {
  const run = await productionSealedRun(t);
  const absolute = join(
    run.baselineDir,
    'artifacts',
    'automation-coverage-ir.json',
  );
  tamperBaseline(run.baselineDir, (manifest) => {
    (manifest['files'] as Dict[])[0]['path'] = absolute;
  });

  const result = evaluateSample(
    'AUTO-001',
    run.runDir,
    THRESHOLDS,
    'automation',
    { baselineDir: run.baselineDir },
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) =>
      error.includes('baseline file path escapes run dir'),
    ),
    (result['errors'] as string[]).join('; '),
  );

  const report = runConformance(run.runDir, {
    baselineDir: run.baselineDir,
  });
  assert.ok(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('baseline file path escapes run dir'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('baseline manifest code_files[] source_path with .. is rejected', async (t) => {
  const run = await productionSealedRun(t);
  tamperBaseline(run.baselineDir, (manifest) => {
    (manifest['code_files'] as Dict[])[0]['source_path'] = '../outside.py';
  });

  const result = evaluateSample(
    'AUTO-001',
    run.runDir,
    THRESHOLDS,
    'automation',
    { baselineDir: run.baselineDir },
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) =>
      error.includes('baseline code path escapes run dir'),
    ),
    (result['errors'] as string[]).join('; '),
  );

  const report = runConformance(run.runDir, {
    baselineDir: run.baselineDir,
  });
  assert.ok(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('baseline code path escapes run dir'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('lifecycle baseline verification rejects escaping manifest paths', async (t) => {
  const run = await productionSealedRun(t);
  tamperBaseline(run.baselineDir, (manifest) => {
    (manifest['files'] as Dict[])[0]['path'] = '../outside.json';
  });

  const result = verifyLifecycle(run.runDir, {
    baselineDir: run.baselineDir,
  });
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) =>
      error.includes('基线 manifest 路径越界：../outside.json'),
    ),
    (result['errors'] as string[]).join('; '),
  );
});

test('safeJoinWithin keeps normal relative paths unchanged', () => {
  const root = join('/tmp', 'atd-root');
  assert.equal(
    safeJoinWithin(root, 'workspace', 'code', 'a.py'),
    join(root, 'workspace', 'code', 'a.py'),
  );
  assert.throws(() => safeJoinWithin(root, '../outside.json'), /路径越界/);
  assert.throws(() => safeJoinWithin(root, '/etc/passwd'), /路径越界/);

  // 未改动 manifest 的历史参考运行仍然通过。
  const result = evaluateSample(
    'AUTO-001',
    REFERENCE,
    THRESHOLDS,
    'automation',
  );
  assert.equal(
    result['status'],
    'pass',
    (result['errors'] as string[]).join('; '),
  );
});
