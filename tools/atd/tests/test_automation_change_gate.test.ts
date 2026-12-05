import assert from 'node:assert/strict';
import { appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { checkAutomationChangeGate } from '../automation_change_gate.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { buildIncrementalRun } from './automation_change_helpers.js';

type Dict = Record<string, any>;

test('E-C-G1 passes when change set covers added/changed/removed and unaffected hashes match', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  const result = checkAutomationChangeGate('E-C-G1', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G1 blocks missing_code for changed cases', async (t) => {
  const { run, baseline, changedCaseIds } = await buildIncrementalRun(t);
  const changedCaseId = changedCaseIds[0];
  assert.ok(changedCaseId, 'fixture must change at least one case');

  // 删掉变更用例的运行计划项：变更集仍记录 changed，但运行计划已无代码目标。
  const planPath = join(run.runDir, 'artifacts', 'automation-plan-ir.json');
  const plan = loadJson(planPath) as Dict;
  plan['items'] = (plan['items'] as Dict[]).filter(
    (item) => item['case_id'] !== changedCaseId,
  );
  writeJsonAtomic(planPath, plan);

  const result = checkAutomationChangeGate('E-C-G1', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`missing_code: ${changedCaseId}`),
    result.blockers.join('; '),
  );
});

test('E-C-G1 blocks unaffected hash drift against baseline', async (t) => {
  const { run, baseline, unaffectedPaths } = await buildIncrementalRun(t);
  const drifted = unaffectedPaths.find((path) => path !== 'conftest.py');
  assert.ok(drifted, 'fixture must keep at least one unaffected code file');

  appendFileSync(join(run.codeRoot, drifted), '\n# drifted after change set\n', 'utf8');

  const result = checkAutomationChangeGate('E-C-G1', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`unaffected_hash_mismatch: ${drifted}`),
    result.blockers.join('; '),
  );
});

test('E-C-G1 blocks a deleted unaffected file', async (t) => {
  const { run, baseline, unaffectedPaths } = await buildIncrementalRun(t);
  const deleted = unaffectedPaths.find((path) => path !== 'conftest.py');
  assert.ok(deleted, 'fixture must keep at least one unaffected code file');

  // 删除未受影响文件：清单仍保留 sync 之前的旧哈希，门禁不得据此放行。
  rmSync(join(run.codeRoot, deleted));

  const result = checkAutomationChangeGate('E-C-G1', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`unaffected_hash_mismatch: ${deleted}`),
    result.blockers.join('; '),
  );
});

test('E-C-G1 blocks a baseline manifest with no files', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  const manifestPath = join(baseline, 'automation-baseline-manifest.json');
  const manifest = loadJson(manifestPath) as Dict;
  manifest['files'] = [];
  writeJsonAtomic(manifestPath, manifest);

  const result = checkAutomationChangeGate('E-C-G1', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes('baseline_manifest_unverifiable'),
    result.blockers.join('; '),
  );
});

test('E-C-G1 blocks missing incremental plan', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);

  rmSync(
    join(run.runDir, 'artifacts', 'automation-plan-incremental-ir.json'),
  );

  const result = checkAutomationChangeGate('E-C-G1', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes('missing_incremental_plan'),
    result.blockers.join('; '),
  );
});
