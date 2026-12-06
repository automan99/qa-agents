/**
 * 增量交付测试夹具（Task 6 起由 Task 7–10 复用）。
 *
 * 先用 `buildDeliveryRun` 生成三用例的完整基线并封存；再基于同一套夹具创建
 * 增量运行：改 1 条、加 1 条、删 1 条，随后跑 设计 → 计划 → 变更集 →
 * 增量计划 → 增量骨架 → 代码同步 → 静态校验。`execute` / `review` 为真时
 * 还会写入受影响用例的执行结果与评审报告。
 *
 * ⚠️ `provider: 'pytest-local'` 与 `buildDeliveryRun` 一样只写入**录制好的**
 * 执行结果，不启动 Python / pytest。
 */
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { approveAutomationArtifacts } from '../automation_approval.js';
import { sealAutomationBaseline } from '../automation_baseline.js';
import { buildAutomationChangeSet } from '../automation_change.js';
import { checkAutomationChangeGate } from '../automation_change_gate.js';
import { buildAutomationCoverage } from '../automation_coverage.js';
import { deriveAutomationDesign } from '../automation_design.js';
import { planIncrementalAutomation } from '../automation_incremental.js';
import { planAutomation } from '../automation_plan.js';
import { readAutomationProfile } from '../automation_profile.js';
import { automationReviewInputHash } from '../automation_review.js';
import {
  scaffoldIncrementalAutomation,
} from '../automation_scaffold.js';
import { syncAutomationCode } from '../code_sync.js';
import { validateCode } from '../code_validate.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { computeContentHash } from '../lifecycle.js';
import { recordExecution } from '../execution_record.js';
import type { RawExecutionResult } from '../execution_types.js';
import { recordGate } from '../run_state.js';
import {
  buildDeliveryRun,
} from './automation_delivery_helpers.js';
import { repoPath, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

const FIXED_TIME = '2026-12-05T00:00:00Z';
const PROJECT_ID = 'PROJ-1';
const TASK_ID = 'TASK-1';
const DESIGN_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'design',
);

const BASELINE_CASE_IDS = ['TC-ORDER-001', 'TC-ORDER-002', 'TC-ORDER-003'];
const CHANGED_CASE_ID = 'TC-ORDER-001';
const UNCHANGED_CASE_ID = 'TC-ORDER-002';
const REMOVED_CASE_ID = 'TC-ORDER-003';
const ADDED_CASE_ID = 'TC-ORDER-004';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function asDictArray(value: unknown): Dict[] {
  return Array.isArray(value) ? value.filter(
    (item): item is Dict =>
      typeof item === 'object' && item !== null && !Array.isArray(item),
  ) : [];
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** 以基础夹具用例为模板，换 case_id / title 生成新用例。 */
function caseFromTemplate(template: Dict, caseId: string, title: string): Dict {
  // 固定 P3，确保增量夹具与基线夹具的优先级一致（优先级参与语义哈希）。
  return { ...clone(template), case_id: caseId, title, priority: 'P3' };
}

function caseIrWith(cases: Dict[]): Dict {
  return {
    artifact_id: 'TCIR-INCREMENTAL',
    artifact_type: 'test_case_ir',
    schema_version: '2.0',
    project_id: PROJECT_ID,
    task_id: TASK_ID,
    source_refs: [{ source: 'prd', path: 'docs/prd.md' }],
    created_by: 'test-fixture',
    created_at: FIXED_TIME,
    version: 1,
    content_hash:
      'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    status: 'draft',
    quality_status: 'pending',
    test_cases: cases,
  };
}

export interface IncrementalRunHandle {
  runDir: string;
  codeRoot: string;
}

export interface BuildIncrementalRunOptions {
  /** 为受影响用例写入执行结果。 */
  execute?: boolean;
  /** 写入评审报告、批准产物并写 E-C-G4 门禁。 */
  review?: boolean;
  provider?: 'mock-pytest' | 'pytest-local';
}

export interface BuildIncrementalRunResult {
  run: IncrementalRunHandle;
  /** 基线目录（字符串，便于直接作为 `baselineDir` 传入门禁）。 */
  baseline: string;
  runDir: string;
  baselineDir: string;
  codeRoot: string;
  affectedCaseIds: string[];
  changedCaseIds: string[];
  addedCaseIds: string[];
  removedCaseIds: string[];
  preservedPaths: string[];
  removedPaths: string[];
  unaffectedPaths: string[];
}

export async function buildIncrementalRun(
  t: TestContext,
  options: BuildIncrementalRunOptions = {},
): Promise<BuildIncrementalRunResult> {
  const provider = options.provider ?? 'pytest-local';

  // ---- 1. 完整基线：三用例交付运行 + 封存 ----
  const template = loadJson(
    join(DESIGN_FIXTURES, 'case-ir-basic.json'),
  );
  const templateCase = asDictArray(template['test_cases'])[0];
  if (templateCase === undefined) {
    throw new Error('design fixture must contain at least one test case');
  }

  const baselineCases = BASELINE_CASE_IDS.map((caseId, index) =>
    caseFromTemplate(templateCase, caseId, `order scenario ${index + 1}`),
  );
  const baselineRun = await buildDeliveryRun(t, {
    assuranceScope: 'contract',
    caseIr: caseIrWith(baselineCases),
    priority: 'P3',
  });

  const baselineDir = join(baselineRun.runDir, 'baseline');
  sealAutomationBaseline({ runDir: baselineRun.runDir, baselineDir });

  // ---- 2. 新运行：改 1 条、加 1 条、删 1 条 ----
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactsDir = join(runDir, 'artifacts');
  const codeRoot = join(runDir, 'workspace', 'code');
  await mkdir(artifactsDir, { recursive: true });
  await mkdir(join(runDir, 'gates'), { recursive: true });

  const runCases = [
    caseFromTemplate(templateCase, CHANGED_CASE_ID, 'order scenario 1 (updated)'),
    caseFromTemplate(templateCase, UNCHANGED_CASE_ID, 'order scenario 2'),
    caseFromTemplate(templateCase, ADDED_CASE_ID, 'order scenario 4'),
  ];
  writeJsonAtomic(
    join(artifactsDir, 'test-case-ir.json'),
    caseIrWith(runCases),
  );
  await cp(
    join(DESIGN_FIXTURES, 'interface-ir-orders.json'),
    join(artifactsDir, 'interface-ir-orders.json'),
  );

  // 从基线复制代码与清单，作为增量流程的起点。
  await cp(join(baselineDir, 'workspace', 'code'), codeRoot, {
    recursive: true,
  });
  await cp(
    join(baselineDir, 'artifacts', 'code-manifest.json'),
    join(artifactsDir, 'code-manifest.json'),
  );

  writeJsonAtomic(join(runDir, 'run.json'), {
    run_id: 'RUN-INCREMENTAL',
    project_id: PROJECT_ID,
    task_id: TASK_ID,
    dag: 'first-design',
    state: 'running',
    created_at: FIXED_TIME,
    assurance_scope: 'contract',
    capability_profile: {
      automation: {
        enabled: true,
        scope: 'incremental',
        scenes: ['common'],
        execution_adapter: provider,
        profile_source: 'init-run',
      },
    },
    phases: {},
    artifacts: [],
    gates: {},
  });

  deriveAutomationDesign({
    runDir,
    projectId: PROJECT_ID,
    taskId: TASK_ID,
  });
  planAutomation({ runDir, projectId: PROJECT_ID, taskId: TASK_ID });
  buildAutomationChangeSet({ runDir, baselineDir });
  const { plan: incrementalPlan } = planIncrementalAutomation({
    runDir,
    baselineDir,
  });
  scaffoldIncrementalAutomation({ runDir, baselineDir });
  syncAutomationCode({ runDir });
  validateCode({ runDir });

  const affectedCaseIds = asStringArray(incrementalPlan['affected_case_ids']);
  const preservedPaths = asDictArray(incrementalPlan['preserved']).map(
    (entry) => String(entry['code_artifact'] ?? ''),
  ).filter((path) => path !== '');
  const removedPaths = asStringArray(incrementalPlan['removed_code']);

  if (options.execute === true) {
    recordExecutionResults(runDir, provider);
  }
  if (options.review === true) {
    await writeReview(runDir, baselineDir, incrementalPlan, provider);
  }

  const changeSet = loadJson(
    join(artifactsDir, 'automation-change-set.json'),
  );
  const unaffectedPaths = asDictArray(
    (changeSet['code'] as Dict | undefined)?.['unaffected'],
  ).map((entry) => String(entry['path'] ?? '')).filter((path) => path !== '');

  return {
    run: { runDir, codeRoot },
    baseline: baselineDir,
    runDir,
    baselineDir,
    codeRoot,
    affectedCaseIds,
    changedCaseIds: [CHANGED_CASE_ID],
    addedCaseIds: [ADDED_CASE_ID],
    removedCaseIds: [REMOVED_CASE_ID],
    preservedPaths,
    removedPaths,
    unaffectedPaths,
  };
}

/**
 * 录制一次覆盖全部计划用例的执行结果。未受影响用例的结果仅作为运行记录，
 * 不是门禁重新验证的依据；E-C-G3 仍以基线哈希证明未受影响部分。
 */
function recordExecutionResults(
  runDir: string,
  provider: 'mock-pytest' | 'pytest-local',
): void {
  const plan = loadJson(join(runDir, 'artifacts', 'automation-plan-ir.json'));
  const results: RawExecutionResult['results'] = asDictArray(plan['items']).map(
    (item) => ({
      case_id: String(item['case_id']),
      code_artifact: String(item['code_artifact']),
      status: 'passed',
      duration_ms: 1,
      failure_category: null,
      skip_reason: null,
      message: null,
      evidence: [],
      retry_of: null,
    }),
  );

  const raw: RawExecutionResult = {
    provider,
    provider_version:
      provider === 'mock-pytest' ? '1.0.0' : 'recorded-fixture-1.0.0',
    engine: 'pytest',
    engine_version: provider === 'pytest-local' ? '8.0.0-recorded' : null,
    started_at: FIXED_TIME,
    finished_at: FIXED_TIME,
    results,
    artifacts: [],
    metadata:
      provider === 'pytest-local' ? { recorded_fixture: true } : { mock: true },
  };
  recordExecution({ runDir, raw });
}

/** 写评审报告、构建覆盖，经生产审批命令批准产物并写 E-C-G1–E-C-G4 门禁。 */
async function writeReview(
  runDir: string,
  baselineDir: string,
  incrementalPlan: Dict,
  provider: 'mock-pytest' | 'pytest-local',
): Promise<void> {
  const profile = readAutomationProfile(loadJson(join(runDir, 'run.json')));
  if (profile === null) {
    throw new Error('fixture run.json 缺少 automation profile');
  }

  // E-C-G1–E-C-G3 必须先于 pre-review 审批产出。
  for (const gateName of ['E-C-G1', 'E-C-G2', 'E-C-G3'] as const) {
    const gate = checkAutomationChangeGate(gateName, {
      runDir,
      baselineDir,
      allowMock: provider === 'mock-pytest',
    });
    writeJsonAtomic(join(runDir, 'gates', `${gateName}.json`), gate);
    recordGate(runDir, gateName, gate.status);
  }

  // pre-review 审批在写评审前完成，评审输入哈希因此保持稳定。
  const pre = approveAutomationArtifacts({
    runDir,
    profile,
    phases: 'pre-review',
  });
  if (pre.blockers.length > 0) {
    throw new Error(`pre-review 审批失败：${pre.blockers.join('; ')}`);
  }

  buildAutomationCoverage({ runDir });

  const reviewInput = automationReviewInputHash(runDir);
  if (reviewInput.hash === null) {
    throw new Error(`评审输入缺失：${reviewInput.missing.join(', ')}`);
  }
  const targetArtifacts = asDictArray(incrementalPlan['items'])
    .map((item) => item['code_artifact'])
    .filter((path): path is string => typeof path === 'string');

  const reviewReport: Dict = {
    artifact_id: 'ARR-INCREMENTAL',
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
  writeJsonAtomic(
    join(runDir, 'artifacts', 'automation-review-report.json'),
    reviewReport,
  );

  // E-C-G4 之后执行 post-review 审批（review report + coverage）。
  const eg4 = checkAutomationChangeGate('E-C-G4', {
    runDir,
    baselineDir,
    allowMock: provider === 'mock-pytest',
  });
  writeJsonAtomic(join(runDir, 'gates', 'E-C-G4.json'), eg4);
  recordGate(runDir, 'E-C-G4', eg4.status);

  const post = approveAutomationArtifacts({
    runDir,
    profile,
    phases: 'post-review',
  });
  if (post.blockers.length > 0) {
    throw new Error(`post-review 审批失败：${post.blockers.join('; ')}`);
  }
}
