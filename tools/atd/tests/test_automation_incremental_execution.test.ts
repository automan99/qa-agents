import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { checkAutomationChangeGate } from '../automation_change_gate.js';
import { buildAutomationCoverage } from '../automation_coverage.js';
import { automationReviewInputHash } from '../automation_review.js';
import { computeContentHash } from '../lifecycle.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { buildIncrementalRun } from './automation_change_helpers.js';
import { runCli } from './helpers.js';

type Dict = Record<string, any>;

const FIXED_TIME = '2026-12-05T00:00:00Z';
const PROJECT_ID = 'PROJ-1';
const TASK_ID = 'TASK-1';

interface IncrementalRunHandle {
  runDir: string;
  baselineDir: string;
  incrementalPlanPath: string;
  affectedCaseIds: string[];
  allCaseIds: string[];
  obligationByCase: Map<string, string>;
}

interface BuildPerCaseObligationOptions {
  /** 只执行受影响用例并写入结果。 */
  execute?: 'affected-only';
}

/**
 * 在增量夹具之上为每个用例写入独立的高风险覆盖义务。
 *
 * 增量执行只跑受影响用例，未受影响义务在执行结果中必然没有证据；如果
 * E-C-G4 仍检查全部义务，affected-only 运行会被误判失败。共享一条义务会
 * 掩盖这个问题，所以这里每用例一条 `OBL-<case_id>`。
 */
async function buildPerCaseObligationIncrementalRun(
  t: TestContext,
  options: BuildPerCaseObligationOptions = {},
): Promise<IncrementalRunHandle> {
  const run = await buildIncrementalRun(t);
  const artifactsDir = join(run.runDir, 'artifacts');
  const caseIrPath = join(artifactsDir, 'test-case-ir.json');
  const caseIr = loadJson(caseIrPath) as Dict;
  const testCases = (caseIr['test_cases'] as Dict[]).filter(
    (item) => typeof item['case_id'] === 'string',
  );

  const obligations: Dict[] = [];
  const obligationByCase = new Map<string, string>();
  for (const testCase of testCases) {
    const caseId = String(testCase['case_id']);
    const obligationId = `OBL-${caseId}`;
    obligationByCase.set(caseId, obligationId);
    testCase['coverage_obligation_ids'] = [obligationId];
    obligations.push({
      obligation_id: obligationId,
      risk_level: 'HIGH',
      statement: `cover ${caseId}`,
      case_ids: [caseId],
    });
  }
  writeJsonAtomic(caseIrPath, caseIr);
  writeJsonAtomic(join(artifactsDir, 'coverage-obligation-ir.json'), {
    artifact_id: 'COBIR-INCREMENTAL',
    artifact_type: 'coverage_obligation_ir',
    schema_version: '1.0',
    project_id: PROJECT_ID,
    task_id: TASK_ID,
    created_by: 'test-fixture',
    created_at: FIXED_TIME,
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    obligations,
  });

  const incrementalPlanPath = join(
    artifactsDir,
    'automation-plan-incremental-ir.json',
  );

  if (options.execute === 'affected-only') {
    await executeIncremental(run.runDir, incrementalPlanPath);
    buildAutomationCoverage({ runDir: run.runDir });
    writeReviewReport(run.runDir, incrementalPlanPath);
  }

  return {
    runDir: run.runDir,
    baselineDir: run.baselineDir,
    incrementalPlanPath,
    affectedCaseIds: run.affectedCaseIds,
    allCaseIds: testCases.map((item) => String(item['case_id'])).sort(),
    obligationByCase,
  };
}

/** 通过 CLI 用增量计划执行；返回按 case_id 索引的执行结果。 */
async function executeIncremental(
  runDir: string,
  incrementalPlanPath: string,
): Promise<{ report: Dict; results: Dict }> {
  const executed = await runCli([
    'execute-automation',
    '--run-dir',
    runDir,
    '--provider',
    'mock-pytest',
    '--plan',
    incrementalPlanPath,
    '--json',
  ]);
  assert.equal(executed.status, 0, executed.stdout + executed.stderr);

  const report = loadJson(
    join(runDir, 'artifacts', 'execution-report-ir.json'),
  ) as Dict;
  const runs = (report['runs'] as Dict[]) ?? [];
  assert.ok(runs.length > 0, 'execution report must contain a run');
  const results: Dict = {};
  for (const entry of (runs[runs.length - 1]['results'] as Dict[]) ?? []) {
    results[String(entry['case_id'])] = entry;
  }
  return { report, results };
}

/** 按增量计划写评审报告；target_artifacts 只覆盖受影响代码。 */
function writeReviewReport(
  runDir: string,
  incrementalPlanPath: string,
): void {
  const plan = loadJson(incrementalPlanPath) as Dict;
  const reviewInput = automationReviewInputHash(runDir);
  assert.ok(reviewInput.hash !== null, 'review input must be complete');

  // coverage 在评审之前生成，与工作流顺序一致。
  const targetArtifacts = (plan['items'] as Dict[])
    .map((item) => item['code_artifact'])
    .filter((path): path is string => typeof path === 'string' && path !== '');

  const reviewReport: Dict = {
    artifact_id: 'ARR-INCREMENTAL-EXEC',
    artifact_type: 'automation_review_report',
    schema_version: '1.0',
    project_id: PROJECT_ID,
    task_id: TASK_ID,
    source_refs: [
      {
        artifact_type: 'automation_plan_incremental_ir',
        path: 'artifacts/automation-plan-incremental-ir.json',
      },
    ],
    created_by: 'test-fixture',
    created_at: FIXED_TIME,
    version: 1,
    content_hash: '',
    status: 'draft',
    quality_status: 'pending',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: reviewInput.hash,
    findings: [],
    target_artifacts: targetArtifacts,
    checked_at: FIXED_TIME,
  };
  reviewReport['content_hash'] = computeContentHash(reviewReport);
  writeJsonAtomic(join(runDir, 'artifacts', 'automation-review-report.json'), reviewReport);
}

test('incremental execution runs only affected cases', async (t) => {
  const run = await buildPerCaseObligationIncrementalRun(t);
  const report = await executeIncremental(run.runDir, run.incrementalPlanPath);
  assert.deepEqual(
    Object.keys(report.results).sort(),
    [...run.affectedCaseIds].sort(),
  );
  assert.ok(
    run.affectedCaseIds.length < run.allCaseIds.length,
    'fixture must keep at least one unaffected case',
  );
});

test('affected-only incremental run passes E-C-G3 and E-C-G4', async (t) => {
  const run = await buildPerCaseObligationIncrementalRun(t, {
    execute: 'affected-only',
  });

  // 夹具必须真的制造“未受影响高风险义务没有本次证据”的情形，否则收窄
  // 覆盖检查的回归不会被触发。
  const unaffectedCaseId = run.allCaseIds.find(
    (caseId) => !run.affectedCaseIds.includes(caseId),
  );
  assert.ok(unaffectedCaseId, 'fixture must keep an unaffected case');
  const coverage = loadJson(
    join(run.runDir, 'artifacts', 'automation-coverage-ir.json'),
  ) as Dict;
  const unaffectedObligation = (coverage['obligations'] as Dict[]).find(
    (obligation) =>
      obligation['obligation_id'] === run.obligationByCase.get(unaffectedCaseId),
  );
  assert.ok(unaffectedObligation, 'unaffected case must have an obligation');
  assert.equal(unaffectedObligation['risk_level'], 'HIGH');
  assert.equal(unaffectedObligation['verified'], false);

  const g3 = checkAutomationChangeGate('E-C-G3', {
    runDir: run.runDir,
    baselineDir: run.baselineDir,
    allowMock: true,
  });
  assert.equal(g3.status, 'pass', g3.blockers.join('; '));

  const g4 = checkAutomationChangeGate('E-C-G4', {
    runDir: run.runDir,
    baselineDir: run.baselineDir,
    allowMock: true,
  });
  assert.equal(g4.status, 'pass', g4.blockers.join('; '));
});
