import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { buildChangeSetFromCases } from '../change_set.js';
import { runCli, tempDir } from './helpers.js';

type Obj = Record<string, any>;

function baselineCases(): Obj[] {
  return [
    { case_id: 'TC-1', title: 'old1', change_status: 'UNCHANGED' },
    { case_id: 'TC-2', title: 'same', change_status: 'UNCHANGED' },
  ];
}

function candidateCases(): Obj[] {
  return [
    { case_id: 'TC-1', title: 'new1', change_status: 'MODIFIED' },
    { case_id: 'TC-2', title: 'same', change_status: 'UNCHANGED' },
    { case_id: 'TC-3', title: 'new', change_status: 'ADDED' },
  ];
}

test('builds from case lists', () => {
  const result = buildChangeSetFromCases(
    baselineCases(),
    candidateCases(),
    { affected_assets: [] },
  );
  const actions: Record<string, string> = {};
  for (const item of result['changes']) {
    actions[item['asset_id']] = item['action'];
  }
  assert.equal(actions['TC-1'], 'MODIFIED');
  assert.equal(actions['TC-2'], 'UNCHANGED');
  assert.equal(actions['TC-3'], 'ADDED');
});

test('CLI change set from run', async (t) => {
  const temp = await tempDir(t);
  const root = temp.path;
  const baseline = join(root, 'baseline');
  mkdirSync(join(baseline, 'artifacts'), { recursive: true });
  writeFileSync(
    join(baseline, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({ test_cases: baselineCases() }),
    'utf8',
  );

  const run = join(root, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R-CHG', project_id: 'P1', task_id: 'R-CHG' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({ test_cases: candidateCases() }),
    'utf8',
  );
  const impact = join(run, 'artifacts', 'impact-ir.json');
  writeFileSync(impact, JSON.stringify({ affected_assets: [] }), 'utf8');
  const out = join(run, 'artifacts', 'change-set.json');

  const result = await runCli([
    'change-set-from-run',
    '--baseline-dir',
    baseline,
    '--run-dir',
    run,
    '--impact',
    impact,
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(data['artifact_type'], 'change_set');
  const actions: Record<string, string> = {};
  for (const item of data['changes']) {
    actions[item['asset_id']] = item['action'];
  }
  assert.equal(actions['TC-1'], 'MODIFIED');
  assert.equal(actions['TC-3'], 'ADDED');
});
