/**
 * 共享交付测试夹具（Task 3 起由 Task 4–10 复用）。
 *
 * 构造一个已走完 设计 → 计划 → 骨架 → 执行 → 覆盖 → 评审 的自动化 run，
 * 并通过生产审批命令（pre-review / post-review）批准产物后写 E-G5 门禁。
 *
 * ⚠️ `provider: 'pytest-local'` 分支只写入**录制好的**执行结果（provider 字段
 * 标为 `pytest-local`），不会启动 Python，也不会真的运行 pytest。它在测试里
 * 仅表示“已记录的保障证据”，不是一次真实执行。
 */
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

import { approveAutomationArtifacts } from '../automation_approval.js';
import { deriveAutomationDesign } from '../automation_design.js';
import { buildAutomationCoverage } from '../automation_coverage.js';
import { planAutomation } from '../automation_plan.js';
import { readAutomationProfile } from '../automation_profile.js';
import { checkAutomationPublishGate } from '../automation_publish_gate.js';
import {
  automationReviewInputHash,
  checkAutomationReviewGate,
} from '../automation_review.js';
import { scaffoldAutomation } from '../automation_scaffold.js';
import { checkAutomationCodeGate, validateCode } from '../code_validate.js';
import { syncAutomationCode } from '../code_sync.js';
import { isDict, loadJson, writeJsonAtomic } from '../common.js';
import { computeContentHash } from '../lifecycle.js';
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

/** assurance 基线必须有可执行实现：把脚手架 stub 替换成确定性通过版本。 */
function filledImplementation(caseId: string): string {
  const functionName = `test_${caseId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')}`;
  const literal = JSON.stringify(caseId);
  return [
    'from __future__ import annotations',
    '',
    'from conftest import case',
    '',
    '',
    `@case(case_id=${literal})`,
    `def ${functionName}():`,
    `    """Generated implementation for ${caseId}."""`,
    `    observed = {"case_id": ${literal}}`,
    `    assert observed["case_id"] == ${literal}`,
    '',
  ].join('\n');
}

async function fillAssuranceCode(runDir: string, codeRoot: string): Promise<void> {
  const plan = loadJson(join(runDir, 'artifacts', 'automation-plan-ir.json'));
  const items = Array.isArray(plan['items']) ? plan['items'].filter(isDict) : [];
  for (const item of items) {
    const caseId = typeof item['case_id'] === 'string' ? item['case_id'] : '';
    const artifact = typeof item['code_artifact'] === 'string' ? item['code_artifact'] : '';
    if (caseId === '' || artifact === '') continue;
    const target = join(codeRoot, ...artifact.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, filledImplementation(caseId), 'utf8');
  }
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
    // 夹具依据 test-case-ir 合成义务，没有 coverage-obligation-ir；run.json
    // 与工具写入 coverage IR 的 `synthetic_obligations` 必须同时声明，E-G5
    // 才接受该豁免（普通用户仅改 run.json 不能自豁免）。
    obligation_source: 'synthetic',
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
  // assurance 要求代码不含 scaffold stub；契约夹具保留 stub 以验证例外。
  if (assuranceScope === 'assurance') {
    await fillAssuranceCode(runDir, codeRoot);
  }
  syncAutomationCode({ runDir });
  validateCode({ runDir });

  // E-G2：代码侧门禁（pre-review 审批要求）。
  const eg2 = checkAutomationCodeGate(runDir);
  writeJsonAtomic(join(runDir, 'gates', 'E-G2.json'), eg2);
  recordGate(runDir, 'E-G2', eg2.status);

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

  // E-G3：contract 允许 mock；assurance 使用录制夹具的 pytest-local 证据。
  const eg3 = checkExecutionGate(runDir, {
    allowMock: assuranceScope === 'contract',
  });
  writeJsonAtomic(join(runDir, 'gates', 'E-G3.json'), eg3);
  recordGate(runDir, 'E-G3', eg3.status);

  const profile = readAutomationProfile(loadJson(join(runDir, 'run.json')));
  if (profile === null) {
    throw new Error('fixture run.json 缺少 automation profile');
  }
  // pre-review 审批在写评审前完成，评审输入哈希因此保持稳定。
  // 夹具可能刻意构造“门禁未过”的场景（如 assurance + mock 证据），此时产物
  // 必须保持未批准，不能伪造 lifecycle 状态；只有非门禁类错误才是夹具 bug。
  const pre = approveAutomationArtifacts({
    runDir,
    profile,
    phases: 'pre-review',
  });
  const preErrors = pre.blockers.filter(
    (blocker) => !blocker.startsWith('gate_not_pass:'),
  );
  if (preErrors.length > 0) {
    throw new Error(`pre-review 审批失败：${preErrors.join('; ')}`);
  }

  buildAutomationCoverage({ runDir, allowSyntheticObligations: true });

  const reviewInput = automationReviewInputHash(runDir);
  if (reviewInput.hash === null) {
    throw new Error(`评审输入缺失：${reviewInput.missing.join(', ')}`);
  }
  const reviewHash = reviewInput.hash;
  const reviewReport: Dict = {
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
  };
  reviewReport['content_hash'] = computeContentHash(reviewReport);
  writeJsonAtomic(reviewInput.path, reviewReport);

  const eg4 = checkAutomationReviewGate(runDir);
  writeJsonAtomic(join(runDir, 'gates', 'E-G4.json'), eg4);
  recordGate(runDir, 'E-G4', eg4.status);

  // post-review 审批在 E-G4 之后、E-G5 之前完成。
  const post = approveAutomationArtifacts({
    runDir,
    profile,
    phases: 'post-review',
  });
  const postErrors = post.blockers.filter(
    (blocker) => !blocker.startsWith('gate_not_pass:'),
  );
  if (postErrors.length > 0) {
    throw new Error(`post-review 审批失败：${postErrors.join('; ')}`);
  }

  // E-G5：完成后写入发布门禁，供封存/发布切片直接读取（失败时如实记录）。
  const eg5 = checkAutomationPublishGate({ runDir, gate: 'E-G5' });
  writeJsonAtomic(join(runDir, 'gates', 'E-G5.json'), eg5);
  recordGate(runDir, 'E-G5', eg5.status);

  return { runDir, codeRoot, reviewHash };
}
