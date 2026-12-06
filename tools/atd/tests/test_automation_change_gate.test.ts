import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import { sealAutomationBaseline } from '../automation_baseline.js';
import { checkAutomationChangeGate } from '../automation_change_gate.js';
import { loadJson, sha256File, writeJsonAtomic } from '../common.js';
import { recordGate } from '../run_state.js';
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

test('E-C-G1 blocks a baseline manifest files[] path escaping the baseline', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  const manifestPath = join(baseline, 'automation-baseline-manifest.json');
  const manifest = loadJson(manifestPath) as Dict;
  (manifest['files'] as Dict[])[0]['path'] = '../outside.json';
  writeJsonAtomic(manifestPath, manifest);

  const result = checkAutomationChangeGate('E-C-G1', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes('baseline_manifest_path_invalid: ../outside.json'),
    result.blockers.join('; '),
  );
});

test('E-C-G3 blocks a baseline manifest code_files[] path escaping the code root', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  const manifestPath = join(baseline, 'automation-baseline-manifest.json');
  const manifest = loadJson(manifestPath) as Dict;
  const entry = (manifest['code_files'] as Dict[])[0];
  assert.ok(entry, 'fixture must record code_files entries');
  entry['path'] = '../outside.py';
  writeJsonAtomic(manifestPath, manifest);

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes('baseline_manifest_path_invalid: ../outside.py'),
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

test('E-C-G2 passes when affected code validates and preserved hashes match', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  const result = checkAutomationChangeGate('E-C-G2', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G2 blocks a tampered preserved file', async (t) => {
  const { run, baseline, preservedPaths } = await buildIncrementalRun(t);
  const tampered = preservedPaths[0];
  assert.ok(tampered, 'fixture must preserve at least one code file');

  appendFileSync(
    join(run.codeRoot, tampered),
    '\n# tampered after sync\n',
    'utf8',
  );

  const result = checkAutomationChangeGate('E-C-G2', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`preserved_hash_mismatch: ${tampered}`),
    result.blockers.join('; '),
  );
});

test('E-C-G2 blocks removed_code still present', async (t) => {
  const { run, baseline, removedPaths } = await buildIncrementalRun(t);
  const restored = removedPaths[0];
  assert.ok(restored, 'fixture must remove at least one code file');

  const target = join(run.codeRoot, restored);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, '# restored removed file\n', 'utf8');

  const result = checkAutomationChangeGate('E-C-G2', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`removed_code_present: ${restored}`),
    result.blockers.join('; '),
  );
});

test('E-C-G2 blocks code validation blockers', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);

  const planPath = join(
    run.runDir,
    'artifacts',
    'automation-plan-incremental-ir.json',
  );
  const plan = loadJson(planPath) as Dict;
  const artifact = String(
    (plan['items'] as Dict[])[0]?.['code_artifact'] ?? '',
  );
  assert.ok(artifact, 'fixture must contain at least one affected item');

  const target = join(run.codeRoot, artifact);
  const source = readFileSync(target, 'utf8');
  writeFileSync(
    target,
    source.replace(
      '    pytest.skip("stub: not implemented")',
      '    assert True',
    ),
    'utf8',
  );

  const result = checkAutomationChangeGate('E-C-G2', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.some((blocker) =>
      blocker.startsWith('code_validation: trivial_assert:'),
    ),
    result.blockers.join('; '),
  );
});

test('E-C-G2 blocks a P1 affected stub', async (t) => {
  const { run, baseline, affectedCaseIds } = await buildIncrementalRun(t);
  const caseId = affectedCaseIds[0];
  assert.ok(caseId, 'fixture must affect at least one case');

  // 受影响代码仍是 scaffold stub；把用例提升为 P1 后必须阻断。
  const caseIrPath = join(run.runDir, 'artifacts', 'test-case-ir.json');
  const caseIr = loadJson(caseIrPath) as Dict;
  const affected = (caseIr['test_cases'] as Dict[]).find(
    (testCase) => testCase['case_id'] === caseId,
  );
  assert.ok(affected, 'affected case must exist in test-case-ir');
  affected['priority'] = 'P1';
  writeJsonAtomic(caseIrPath, caseIr);

  const result = checkAutomationChangeGate('E-C-G2', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`high_risk_stub: ${caseId}`),
    result.blockers.join('; '),
  );
});

test('E-C-G3 passes when affected cases have results and unaffected have baseline proof', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true });
  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G3 blocks a missing affected-case result', async (t) => {
  const { run, baseline, affectedCaseIds } = await buildIncrementalRun(t, {
    execute: true,
  });
  const caseId = affectedCaseIds[0];
  assert.ok(caseId, 'fixture must affect at least one case');

  // 删掉一个受影响用例的执行结果：计划项仍在，但结果缺失必须阻断。
  const reportPath = join(
    run.runDir,
    'artifacts',
    'execution-report-ir.json',
  );
  const report = loadJson(reportPath) as Dict;
  for (const runEntry of report['runs'] as Dict[]) {
    runEntry['results'] = (runEntry['results'] as Dict[]).filter(
      (entry) => entry['case_id'] !== caseId,
    );
  }
  writeJsonAtomic(reportPath, report);

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`missing_result: ${caseId}`),
    result.blockers.join('; '),
  );
});

test('E-C-G3 blocks when unaffected baseline proof is absent', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true });

  // 抹掉变更集自报的未受影响清单：门禁必须独立推导并阻断缺少基线证明。
  const changeSetPath = join(
    run.runDir,
    'artifacts',
    'automation-change-set.json',
  );
  const changeSet = loadJson(changeSetPath) as Dict;
  delete (changeSet['code'] as Dict)['unaffected'];
  writeJsonAtomic(changeSetPath, changeSet);

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.some((blocker) =>
      blocker.startsWith('unaffected_proof_missing:'),
    ),
    result.blockers.join('; '),
  );
});

test('E-C-G3 blocks mock evidence when allowMock is false', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    provider: 'mock-pytest',
  });
  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes('mock_evidence_requires_conformance'),
    result.blockers.join('; '),
  );
});

test('E-C-G3 requires added/changed results even when affected_case_ids is emptied', async (t) => {
  const { run, baseline, affectedCaseIds } = await buildIncrementalRun(t, {
    execute: true,
  });
  assert.ok(affectedCaseIds.length > 0, 'fixture must affect cases');

  // 篡改增量计划：清空自报受影响集。
  const planPath = join(
    run.runDir,
    'artifacts',
    'automation-plan-incremental-ir.json',
  );
  const plan = loadJson(planPath) as Dict;
  plan['affected_case_ids'] = [];
  writeJsonAtomic(planPath, plan);

  // 同时只让未受影响用例留下执行结果，模拟“只跑未受影响集”的绕过尝试。
  const reportPath = join(
    run.runDir,
    'artifacts',
    'execution-report-ir.json',
  );
  const report = loadJson(reportPath) as Dict;
  for (const runEntry of report['runs'] as Dict[]) {
    runEntry['results'] = (runEntry['results'] as Dict[]).filter(
      (entry) => !affectedCaseIds.includes(String(entry['case_id'])),
    );
  }
  writeJsonAtomic(reportPath, report);

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  for (const caseId of affectedCaseIds) {
    assert.ok(
      result.blockers.includes(`missing_result: ${caseId}`),
      result.blockers.join('; '),
    );
    assert.ok(
      result.blockers.includes(
        `incremental_plan_missing_affected_case: ${caseId}`,
      ),
      result.blockers.join('; '),
    );
  }
});

test('E-C-G3 rejects a non-array affected_case_ids as invalid plan', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true });

  const planPath = join(
    run.runDir,
    'artifacts',
    'automation-plan-incremental-ir.json',
  );
  const plan = loadJson(planPath) as Dict;
  plan['affected_case_ids'] = 'TC-ORDER-001';
  writeJsonAtomic(planPath, plan);

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes('invalid_incremental_plan'),
    result.blockers.join('; '),
  );
});

test('E-C-G3 rejects a non-array cases.added as invalid change set', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true });

  // present-but-non-array 不得被静默转成 []：否则必测集合会变空。
  const changeSetPath = join(
    run.runDir,
    'artifacts',
    'automation-change-set.json',
  );
  const changeSet = loadJson(changeSetPath) as Dict;
  (changeSet['cases'] as Dict)['added'] = 'TC-ORDER-004';
  writeJsonAtomic(changeSetPath, changeSet);

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes('invalid_change_set'),
    result.blockers.join('; '),
  );
});

test('E-C-G4 rejects a non-string element in cases.changed', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  // 元素非法同样算 malformed，不能过滤掉后让 E-C-G4 收窄必评审集合。
  const changeSetPath = join(
    run.runDir,
    'artifacts',
    'automation-change-set.json',
  );
  const changeSet = loadJson(changeSetPath) as Dict;
  (changeSet['cases'] as Dict)['changed'] = [123];
  writeJsonAtomic(changeSetPath, changeSet);

  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes('invalid_change_set'),
    result.blockers.join('; '),
  );
});

test('E-C-G3 passes with a well-formed change set', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true });

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(
    result.blockers.includes('invalid_change_set'),
    false,
    'valid change set must not be flagged as invalid',
  );
});

test('E-C-G3 blocks mock evidence in an assurance run even when allowMock is passed', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    provider: 'mock-pytest',
  });
  const runJsonPath = join(run.runDir, 'run.json');
  const runJson = loadJson(runJsonPath) as Dict;
  runJson['assurance_scope'] = 'assurance';
  writeJsonAtomic(runJsonPath, runJson);

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
    allowMock: true,
  });
  assert.ok(
    result.blockers.includes('mock_evidence_requires_conformance'),
    result.blockers.join('; '),
  );
});

test('E-C-G3 allows mock evidence in a contract run when allowMock is passed', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    provider: 'mock-pytest',
  });

  const result = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: baseline,
    allowMock: true,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G4 passes when the review covers affected cases and hashes match', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });
  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G4 blocks a review hash mismatch', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  // 评审报告绑定篡改后的输入哈希：不得采信评审自报结论。
  const reportPath = join(
    run.runDir,
    'artifacts',
    'automation-review-report.json',
  );
  const report = loadJson(reportPath) as Dict;
  report['input_manifest_hash'] = `sha256:${'0'.repeat(64)}`;
  writeJsonAtomic(reportPath, report);

  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes('review_input_hash_mismatch'),
    result.blockers.join('; '),
  );
});

test('E-C-G4 blocks a blocker finding', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  const reportPath = join(
    run.runDir,
    'artifacts',
    'automation-review-report.json',
  );
  const report = loadJson(reportPath) as Dict;
  report['findings'] = [
    {
      code: 'ASSERTION_WEAK',
      severity: 'blocker',
      message: 'only checks the HTTP status code',
    },
  ];
  writeJsonAtomic(reportPath, report);

  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.some((blocker) =>
      blocker.startsWith('review_finding_blocker:'),
    ),
    result.blockers.join('; '),
  );
});

test('E-C-G4 blocks when review target does not include an affected code file', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  const plan = loadJson(
    join(run.runDir, 'artifacts', 'automation-plan-incremental-ir.json'),
  ) as Dict;
  const artifact = String(
    (plan['items'] as Dict[])[0]?.['code_artifact'] ?? '',
  );
  assert.ok(artifact, 'fixture must contain at least one affected item');

  // 评审覆盖清单漏掉受影响代码：不得把未评审的代码当作已复查。
  const reportPath = join(
    run.runDir,
    'artifacts',
    'automation-review-report.json',
  );
  const report = loadJson(reportPath) as Dict;
  report['target_artifacts'] = (report['target_artifacts'] as string[]).filter(
    (path) => path !== artifact,
  );
  writeJsonAtomic(reportPath, report);

  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`review_target_missing: ${artifact}`),
    result.blockers.join('; '),
  );
});

test('E-C-G4 blocks an affected plan item with a blank code_artifact', async (t) => {
  const { run, baseline, affectedCaseIds } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });
  const caseId = affectedCaseIds[0];
  assert.ok(caseId, 'fixture must affect at least one case');

  // 清空受影响计划项的代码目标：评审覆盖检查不得静默跳过该用例。
  const planPath = join(
    run.runDir,
    'artifacts',
    'automation-plan-incremental-ir.json',
  );
  const plan = loadJson(planPath) as Dict;
  const item = (plan['items'] as Dict[]).find(
    (entry) => entry['case_id'] === caseId,
  );
  assert.ok(item, 'affected case must exist in the incremental plan');
  item['code_artifact'] = '';
  writeJsonAtomic(planPath, plan);

  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes(`missing_affected_code: ${caseId}`),
    result.blockers.join('; '),
  );
});

test('E-C-G4 blocks when an affected case has no passed result', async (t) => {
  const { run, baseline, affectedCaseIds } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });
  const caseId = affectedCaseIds[0];
  assert.ok(caseId, 'fixture must affect at least one case');

  // 受影响用例（即使不是 P0/P1）也必须有 passed 结果；删掉结果必须阻断。
  const reportPath = join(
    run.runDir,
    'artifacts',
    'execution-report-ir.json',
  );
  const report = loadJson(reportPath) as Dict;
  for (const runEntry of report['runs'] as Dict[]) {
    runEntry['results'] = (runEntry['results'] as Dict[]).filter(
      (entry) => entry['case_id'] !== caseId,
    );
  }
  writeJsonAtomic(reportPath, report);

  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.ok(
    result.blockers.includes(`case_not_passed: ${caseId}`),
    result.blockers.join('; '),
  );
});

test('E-C-G4 passes when only an unaffected case fails', async (t) => {
  const { run, baseline, affectedCaseIds } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  const caseIr = loadJson(
    join(run.runDir, 'artifacts', 'test-case-ir.json'),
  ) as Dict;
  const affected = new Set(affectedCaseIds);
  const unaffectedCase = (caseIr['test_cases'] as Dict[]).find(
    (testCase) => !affected.has(String(testCase['case_id'])),
  );
  assert.ok(unaffectedCase, 'fixture must keep at least one unaffected case');
  const unaffectedCaseId = String(unaffectedCase['case_id']);

  // 未受影响用例失败不要求重新评审通过：其证明来自基线哈希（E-C-G3）。
  const reportPath = join(
    run.runDir,
    'artifacts',
    'execution-report-ir.json',
  );
  const report = loadJson(reportPath) as Dict;
  for (const runEntry of report['runs'] as Dict[]) {
    for (const entry of runEntry['results'] as Dict[]) {
      if (entry['case_id'] === unaffectedCaseId) {
        entry['status'] = 'failed';
        entry['failure_category'] = 'case_defect';
      }
    }
  }
  writeJsonAtomic(reportPath, report);

  const result = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

/* ------------------------------------------------------------------ */
/* E-C-G5：增量封存门禁                                                */
/* ------------------------------------------------------------------ */

test('E-C-G5 passes after E-C-G4 and affected execution evidence', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });
  const result = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G5 blocks when the E-C-G4 gate result is missing', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  // E-C-G5 只依赖 E-C-G4 的门禁产物；产物缺失即视为未通过（fail closed），
  // 不能因为 run.json.gates 里仍有旧登记就放行。
  rmSync(join(run.runDir, 'gates', 'E-C-G4.json'));

  const result = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes('missing_gate: E-C-G4'),
    result.blockers.join('; '),
  );
});

test('E-C-G5 requires every E-C-G1..E-C-G4 gate artifact to pass', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  // 完整的增量链把变更集一致性、代码哈希证明与执行覆盖绑定到封存决策上：
  // 任一前置门禁缺失或未 pass，E-C-G5 都必须阻断。
  for (const gateName of ['E-C-G1', 'E-C-G2', 'E-C-G3', 'E-C-G4']) {
    const gatePath = join(run.runDir, 'gates', `${gateName}.json`);
    const original = loadJson(gatePath) as Dict;
    assert.equal(original['status'], 'pass', `fixture ${gateName} must pass`);

    rmSync(gatePath);
    const missing = checkAutomationChangeGate('E-C-G5', {
      runDir: run.runDir,
      baselineDir: baseline,
    });
    assert.equal(missing.status, 'fail');
    assert.ok(
      missing.blockers.includes(`missing_gate: ${gateName}`),
      missing.blockers.join('; '),
    );

    writeJsonAtomic(gatePath, { ...original, status: 'fail' });
    const notPass = checkAutomationChangeGate('E-C-G5', {
      runDir: run.runDir,
      baselineDir: baseline,
    });
    assert.equal(notPass.status, 'fail');
    assert.ok(
      notPass.blockers.includes(`gate_not_pass: ${gateName}`),
      notPass.blockers.join('; '),
    );

    writeJsonAtomic(gatePath, original);
  }
});

test('E-C-G5 binds the change-set baseline to the evaluated baseline', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  const otherBaseline = join(run.runDir, 'other-baseline');
  const result = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir: otherBaseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes(
      `change_set_baseline_mismatch: ${resolve(baseline)} != ${resolve(
        otherBaseline,
      )}`,
    ),
    result.blockers.join('; '),
  );
});

test('E-C-G5 only requires affected HIGH/CRITICAL obligations to be verified', async (t) => {
  const { run, baseline, changedCaseIds } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });
  const affectedCaseId = changedCaseIds[0];
  assert.ok(affectedCaseId, 'fixture must change at least one case');
  // 未受影响用例的保障沿用基线状态，不要求本次重新核实。
  const unaffectedCaseId = 'TC-ORDER-002';

  const runJsonPath = join(run.runDir, 'run.json');
  const runJson = loadJson(runJsonPath) as Dict;
  runJson['assurance_scope'] = 'assurance';
  writeJsonAtomic(runJsonPath, runJson);

  const coveragePath = join(
    run.runDir,
    'artifacts',
    'automation-coverage-ir.json',
  );
  const coverage = loadJson(coveragePath) as Dict;
  const obligations = coverage['obligations'] as Dict[];
  const obligationFor = (caseId: string): Dict => {
    const found = obligations.find(
      (entry) =>
        Array.isArray(entry['case_ids']) && entry['case_ids'].includes(caseId),
    );
    assert.ok(found, `coverage fixture must contain an obligation for ${caseId}`);
    return found;
  };
  const affected = obligationFor(affectedCaseId);
  const unaffected = obligationFor(unaffectedCaseId);
  for (const obligation of [affected, unaffected]) {
    obligation['risk_level'] = 'HIGH';
    obligation['verified'] = false;
    obligation['disposition'] = 'pending';
  }
  writeJsonAtomic(coveragePath, coverage);

  const result = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes(
      `coverage_unverified: ${String(affected['obligation_id'])}`,
    ),
    result.blockers.join('; '),
  );
  assert.equal(
    result.blockers.includes(
      `coverage_unverified: ${String(unaffected['obligation_id'])}`,
    ),
    false,
    'unaffected obligations inherit the baseline and must not be re-verified',
  );
});

test('incremental seal writes parent_baseline_id and change_set_hash', async (t) => {
  const { run, baselineDir } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  const gate = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir,
  });
  assert.equal(gate.status, 'pass', gate.blockers.join('; '));
  writeJsonAtomic(join(run.runDir, 'gates', 'E-C-G5.json'), gate);
  recordGate(run.runDir, 'E-C-G5', gate.status);

  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: join(run.runDir, 'baseline-incremental'),
    gate: 'E-C-G5',
  });
  assert.equal(sealed.manifest['parent_baseline_id'], baselineDir);
  assert.equal(
    sealed.manifest['change_set_hash'],
    sha256File(join(run.runDir, 'artifacts', 'automation-change-set.json')),
  );
  // 封存不得顺带发布：目标仓库只在显式 publish-automation-code 时写入。
  assert.equal(
    existsSync(join(run.runDir, 'artifacts', 'publish-record.json')),
    false,
  );
});
