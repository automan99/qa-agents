/**
 * 共享交付测试夹具（Task 3 起由 Task 4–10 复用）。
 *
 * 构造一个已走完 设计 → 计划 → 骨架 → 执行 → 覆盖 → 评审 的自动化 run，
 * 并预先写好 E-G3 / E-G4 门禁与已批准状态。
 *
 * ⚠️ `provider: 'pytest-local'` 分支只写入**录制好的**执行结果（provider 字段
 * 标为 `pytest-local`），不会启动 Python，也不会真的运行 pytest。它在测试里
 * 仅表示“已记录的保障证据”，不是一次真实执行。
 */
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { deriveAutomationDesign } from '../automation_design.js';
import { buildAutomationCoverage } from '../automation_coverage.js';
import { planAutomation } from '../automation_plan.js';
import { checkAutomationPublishGate } from '../automation_publish_gate.js';
import {
  automationReviewInputHash,
  checkAutomationReviewGate,
} from '../automation_review.js';
import { scaffoldAutomation } from '../automation_scaffold.js';
import { validateCode } from '../code_validate.js';
import { syncAutomationCode } from '../code_sync.js';
import { isDict, loadJson, writeJsonAtomic } from '../common.js';
import { checkExecutionGate, recordExecution } from '../execution_record.js';
import type { RawExecutionResult } from '../execution_types.js';
import { recordGate } from '../run_state.js';
import { repoPath, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

const FIXED_TIME = '2026-12-05T00:00:00Z';
const DESIGN_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'design',
);
const APPROVED_ARTIFACTS = [
  'code-manifest.json',
  'execution-report-ir.json',
  'automation-review-report.json',
  'automation-coverage-ir.json',
];

export interface BuildDeliveryRunOptions {
  assuranceScope?: 'contract' | 'assurance';
  provider?: 'mock-pytest' | 'pytest-local';
  /** 覆盖用例优先级；默认 P3，避免骨架 stub 触发 E-G2 高风险阻断。 */
  priority?: string;
  /**
   * 可选的用例 IR 覆盖；缺省使用 `case-ir-basic.json` 夹具。增量门禁夹具需要
   * 多用例基线，因此允许调用方传入一份克隆并扩展后的 IR。
   */
  caseIr?: Record<string, unknown>;
}

export interface DeliveryRunHandle {
  runDir: string;
  codeRoot: string;
  reviewHash: string;
}

export async function buildDeliveryRun(
  t: TestContext,
  options: BuildDeliveryRunOptions = {},
): Promise<DeliveryRunHandle> {
  const assuranceScope = options.assuranceScope ?? 'contract';
  const provider =
    options.provider ??
    (assuranceScope === 'contract' ? 'mock-pytest' : 'pytest-local');
  const priority = options.priority ?? 'P3';

  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactsDir = join(runDir, 'artifacts');
  const codeRoot = join(runDir, 'workspace', 'code');
  await mkdir(artifactsDir, { recursive: true });
  await mkdir(join(runDir, 'gates'), { recursive: true });

  await copyFile(
    join(DESIGN_FIXTURES, 'case-ir-basic.json'),
    join(artifactsDir, 'test-case-ir.json'),
  );
  if (options.caseIr !== undefined) {
    writeJsonAtomic(join(artifactsDir, 'test-case-ir.json'), options.caseIr);
  }
  await copyFile(
    join(DESIGN_FIXTURES, 'interface-ir-orders.json'),
    join(artifactsDir, 'interface-ir-orders.json'),
  );

  // 骨架当前生成 stub；P0/P1 会被 E-G2 高风险 stub 阻断，交付夹具默认用 P3。
  const caseIr = loadJson(join(artifactsDir, 'test-case-ir.json'));
  for (const testCase of Array.isArray(caseIr['test_cases'])
    ? caseIr['test_cases'].filter(isDict)
    : []) {
    testCase['priority'] = priority;
  }
  writeJsonAtomic(join(artifactsDir, 'test-case-ir.json'), caseIr);

  writeJsonAtomic(join(runDir, 'run.json'), {
    run_id: 'RUN-DELIVERY',
    project_id: 'PROJ-1',
    task_id: 'TASK-1',
    dag: 'first-design',
    state: 'running',
    created_at: FIXED_TIME,
    assurance_scope: assuranceScope,
    capability_profile: {
      automation: {
        enabled: true,
        scope: 'full',
        scenes: ['common'],
        execution_adapter: provider,
        profile_source: 'init-run',
      },
    },
    phases: {},
    artifacts: [],
    gates: {},
  });

  deriveAutomationDesign({ runDir, projectId: 'PROJ-1', taskId: 'TASK-1' });
  planAutomation({ runDir, projectId: 'PROJ-1', taskId: 'TASK-1' });
  scaffoldAutomation({ runDir, projectId: 'PROJ-1', taskId: 'TASK-1' });
  syncAutomationCode({ runDir });
  validateCode({ runDir });

  const plan = loadJson(join(artifactsDir, 'automation-plan-ir.json'));
  const items = Array.isArray(plan['items']) ? plan['items'].filter(isDict) : [];
  const results: RawExecutionResult['results'] = items.map((item) => ({
    case_id: String(item['case_id']),
    code_artifact: String(item['code_artifact']),
    status: 'passed',
    duration_ms: 1,
    failure_category: null,
    skip_reason: null,
    message: null,
    evidence: [],
    retry_of: null,
  }));

  // 录制夹具：不启动 Python / pytest，仅把结果交给工具平面记录。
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

  buildAutomationCoverage({ runDir });

  const reviewInput = automationReviewInputHash(runDir);
  if (reviewInput.hash === null) {
    throw new Error(`评审输入缺失：${reviewInput.missing.join(', ')}`);
  }
  const reviewHash = reviewInput.hash;
  writeJsonAtomic(reviewInput.path, {
    artifact_id: 'ARR-DELIVERY',
    artifact_type: 'automation_review_report',
    schema_version: '1.0',
    project_id: 'PROJ-1',
    task_id: 'TASK-1',
    source_refs: [
      {
        artifact_type: 'automation_plan_ir',
        path: 'artifacts/automation-plan-ir.json',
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
    input_manifest_hash: reviewHash,
    findings: [],
    target_artifacts: items.map((item) => item['code_artifact']),
    checked_at: FIXED_TIME,
  });

  // E-G3：contract 允许 mock；assurance 使用录制夹具的 pytest-local 证据。
  const eg3 = checkExecutionGate(runDir, {
    allowMock: assuranceScope === 'contract',
  });
  writeJsonAtomic(join(runDir, 'gates', 'E-G3.json'), eg3);
  recordGate(runDir, 'E-G3', eg3.status);

  const eg4 = checkAutomationReviewGate(runDir);
  writeJsonAtomic(join(runDir, 'gates', 'E-G4.json'), eg4);
  recordGate(runDir, 'E-G4', eg4.status);

  // 测试夹具直接构造已批准状态；声明的内容哈希保持不变，评审哈希仍匹配。
  for (const name of APPROVED_ARTIFACTS) {
    const path = join(artifactsDir, name);
    const artifact: Dict = loadJson(path);
    artifact['status'] = 'approved';
    artifact['quality_status'] = 'passed';
    writeJsonAtomic(path, artifact);
  }

  // E-G5：完成后写入发布门禁，供封存/发布切片直接读取（失败时如实记录）。
  const eg5 = checkAutomationPublishGate({ runDir, gate: 'E-G5' });
  writeJsonAtomic(join(runDir, 'gates', 'E-G5.json'), eg5);
  recordGate(runDir, 'E-G5', eg5.status);

  return { runDir, codeRoot, reviewHash };
}
