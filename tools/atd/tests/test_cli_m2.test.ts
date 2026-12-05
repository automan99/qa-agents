import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { readJson, runCli, tempDir } from './helpers.js';

test('publish baseline command publishes change run', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  mkdirSync(join(run, 'gates'));
  writeFileSync(
    join(run, 'artifacts', 'a.json'),
    JSON.stringify({ artifact_type: 'test_case_ir', status: 'draft' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'gates', 'C-G4.json'),
    JSON.stringify({ status: 'pass' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1', dag: 'change' }),
    'utf8',
  );
  const baseline = join(dir.path, 'baseline');
  const result = await runCli([
    'publish-baseline',
    '--run-dir',
    run,
    '--baseline-dir',
    baseline,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(baseline, 'manifest.json')));
});

test('publish baseline refuses failed gate', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  mkdirSync(join(run, 'gates'));
  writeFileSync(
    join(run, 'gates', 'C-G4.json'),
    JSON.stringify({ status: 'fail' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1', dag: 'change' }),
    'utf8',
  );
  const result = await runCli([
    'publish-baseline',
    '--run-dir',
    run,
    '--baseline-dir',
    join(dir.path, 'baseline'),
  ]);
  assert.notEqual(result.status, 0);
});

test('compare baseline command reports unchanged and modified', async (t) => {
  const dir = await tempDir(t);
  const old = join(dir.path, 'old');
  const next = join(dir.path, 'new');
  for (const target of [old, next]) {
    mkdirSync(join(target, 'artifacts'), { recursive: true });
  }
  writeFileSync(join(old, 'artifacts', 'same.json'), 'same', 'utf8');
  writeFileSync(join(next, 'artifacts', 'same.json'), 'same', 'utf8');
  writeFileSync(join(old, 'artifacts', 'changed.json'), 'old', 'utf8');
  writeFileSync(join(next, 'artifacts', 'changed.json'), 'new', 'utf8');
  const result = await runCli([
    'compare-baseline',
    '--old',
    old,
    '--new',
    next,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.deepEqual(data['unchanged'], ['artifacts/same.json']);
  assert.deepEqual(data['modified'], ['artifacts/changed.json']);
});

test('change set command honours versions', async (t) => {
  const dir = await tempDir(t);
  const base = join(dir.path, 'base.json');
  const candidate = join(dir.path, 'candidate.json');
  const impact = join(dir.path, 'impact.json');
  const out = join(dir.path, 'change-set.json');
  writeFileSync(base, JSON.stringify({ 'TC-1': { v: 1 } }), 'utf8');
  writeFileSync(candidate, JSON.stringify({ 'TC-1': { v: 2 } }), 'utf8');
  writeFileSync(impact, JSON.stringify({ affected_assets: [] }), 'utf8');
  const result = await runCli([
    'change-set',
    '--base',
    base,
    '--candidate',
    candidate,
    '--impact',
    impact,
    '--out',
    out,
    '--base-version',
    'V2',
    '--target-version',
    'V3',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = (await readJson(out)) as Record<string, any>;
  assert.equal(data['base_version'], 'V2');
  assert.equal(data['target_version'], 'V3');
  assert.equal(data['changes'][0]['action'], 'MODIFIED');
});

test('merge incremental command merges baseline and changes', async (t) => {
  const dir = await tempDir(t);
  const baseline = join(dir.path, 'baseline');
  mkdirSync(join(baseline, 'artifacts'), { recursive: true });
  writeFileSync(
    join(baseline, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      artifact_id: 'TC-IR-BASE',
      version: 1,
      test_cases: [
        { case_id: 'TC-1', title: 'old' },
        { case_id: 'TC-2', title: 'same' },
      ],
    }),
    'utf8',
  );
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts', 'incremental'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'R-CHG',
      project_id: 'P1',
      task_id: 'R-CHG',
    }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'incremental', 'order.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      test_cases: [
        { case_id: 'TC-1', title: 'new', change_status: 'MODIFIED' },
        { case_id: 'TC-3', title: 'add', change_status: 'ADDED' },
      ],
    }),
    'utf8',
  );
  const result = await runCli([
    'merge-incremental',
    '--baseline-dir',
    baseline,
    '--run-dir',
    run,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const merged = (await readJson(
    join(run, 'artifacts', 'test-case-ir.json'),
  )) as Record<string, any>;
  assert.deepEqual(
    (merged['test_cases'] as any[]).map((testCase) => testCase['case_id']),
    ['TC-1', 'TC-2', 'TC-3'],
  );
  assert.equal(merged['test_cases'][1]['title'], 'same');
  assert.equal(merged['version'], 2);
  assert.equal(merged['supersedes'], 'TC-IR-BASE');
});
