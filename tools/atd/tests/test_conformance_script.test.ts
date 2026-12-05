import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath, runCli, runScript, tempDir } from './helpers.js';
import { FILES, full_artifacts } from './test_full_pipeline.test.js';

test('conformance script runs and reports g1 failure', async (t) => {
  const artifacts = full_artifacts();
  const requirements = artifacts['requirement_ir']['requirements'] as Array<
    Record<string, unknown>
  >;
  requirements[1]['ambiguities'] = [
    {
      id: 'AMB-1',
      description: 'VIP limit is undefined',
      severity: 'high',
      status: 'open',
    },
  ];
  artifacts['requirement_quality_report']['blocking_items'] = [
    'VIP limit is undefined',
  ];

  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  for (const [artifactType, data] of Object.entries(artifacts)) {
    writeFileSync(
      join(runDir, 'artifacts', FILES[artifactType]),
      JSON.stringify(data),
      'utf8',
    );
  }
  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    runDir,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['g1'], 'fail');
  assert.deepEqual(report['problems'], []);
});

test('check gate updates run state', async (t) => {
  const { initRun } = await import('../init_run.js');
  const tmp = await tempDir(t);
  const root = tmp.path;
  const doc = join(root, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(root, '.atd'), 'P1', 'RUN-1', [doc]);
  writeFileSync(
    join(runDir, 'artifacts', 'requirement-ir.json'),
    JSON.stringify(full_artifacts()['requirement_ir']),
    'utf8',
  );
  const result = await runCli([
    'check-gate',
    '--gate',
    'G1',
    '--run-dir',
    runDir,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const run = JSON.parse((await import('node:fs')).readFileSync(
    join(runDir, 'run.json'),
    'utf8',
  ));
  assert.equal(run['phases']['A1']['status'], 'passed');
  assert.equal(run['gates']['G1'], 'pass');
});
