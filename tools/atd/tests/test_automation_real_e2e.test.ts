/**
 * R-024 真实端到端交付测试：从 `init-run --automation full` 开始，走完整的
 * 生产路径直到封存、发布与 `verifyLifecycle` 零错误；另有一条 affected-only
 * 增量分支验证 E-C-G1–E-C-G5 与「只封存、不自动发布」。
 *
 * 本测试只把契约执行证据 mock 化（`provider: mock-pytest`，报告中明确标记
 * `metadata.mock`）；其余步骤全部调用真实 CLI/工具平面：审批、门禁、封存与
 * 发布都不是测试夹具伪造的状态。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { automationArtifactHash } from '../automation_approval.js';
import { automationReviewInputHash } from '../automation_review.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { computeContentHash, verifyLifecycle } from '../lifecycle.js';
import { validateArtifact } from '../validate.js';
import { repoPath, runCli, tempDir } from './helpers.js';

type Dict = Record<string, any>;

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'real-e2e',
);
const FIXED_TIME = '2026-12-06T00:00:00Z';
const PROJECT_ID = 'PROJ-E2E';
const TASK_ID = 'TASK-E2E';
const PLAN_RELATIVE = join('artifacts', 'automation-plan-ir.json');
const INCREMENTAL_PLAN_RELATIVE = join(
  'artifacts',
  'automation-plan-incremental-ir.json',
);

interface RealRunOptions {
  runId: string;
  scope: 'full' | 'incremental';
  caseIr: Dict;
  interfaceIr?: Dict;
  obligations?: Dict;
  assuranceScope?: 'contract' | 'assurance';
  adapter?: 'mock-pytest' | 'pytest-local';
}

interface RealRunHandle {
  dir: string;
  root: string;
  runDir: string;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 运行真实 CLI；非零退出码直接失败，避免把半条链当成功。 */
async function expectCli(args: string[]): Promise<string> {
  const result = await runCli(args);
  assert.equal(
    result.status,
    0,
    `${args[0]} 失败：\n${result.stdout}\n${result.stderr}`,
  );
  return result.stdout;
}

async function expectCliJson(args: string[]): Promise<Dict> {
  return JSON.parse(await expectCli(args)) as Dict;
}

/** 用 `init-run --automation full` 创建运行，并写入输入 IR 与契约范围声明。 */
async function initRealRun(
  t: TestContext,
  options: RealRunOptions,
): Promise<RealRunHandle> {
  const dir = await tempDir(t);
  const root = join(dir.path, '.atd');
  const doc = join(dir.path, 'prd.md');
  await writeFile(doc, '# 需求\n\n提交订单。\n', 'utf8');

  const runDir = (
    await expectCli([
      'init-run',
      '--root',
      root,
      '--project',
      PROJECT_ID,
      '--run-id',
      options.runId,
      '--doc',
      doc,
      '--automation',
      'full',
      '--automation-scope',
      options.scope,
      '--assurance-scope',
      options.assuranceScope ?? 'contract',
    ])
  ).trim();

  // 通过生产入口声明证据范围；后续门禁据此决定是否放行 mock 证据
  // （缺失时按 assurance fail closed）。测试不再手改 run.json。

  await expectCli([
    'set-automation-profile',
    '--run-dir',
    runDir,
    '--enabled',
    'true',
    '--scope',
    options.scope,
    '--execution-adapter',
    options.adapter ?? 'mock-pytest',
  ]);

  const interfaceIr =
    options.interfaceIr ?? (loadJson(join(FIXTURES, 'interface-ir.json')) as Dict);
  writeJsonAtomic(join(runDir, 'artifacts', 'test-case-ir.json'), options.caseIr);
  writeJsonAtomic(join(runDir, 'artifacts', 'interface-ir.json'), interfaceIr);
  if (options.obligations !== undefined) {
    writeJsonAtomic(
      join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
      options.obligations,
    );
  }

  return { dir: dir.path, root, runDir };
}

function planArtifacts(runDir: string, planRelative = PLAN_RELATIVE): string[] {
  const plan = loadJson(join(runDir, planRelative)) as Dict;
  return (plan['items'] as Dict[])
    .map((item) => item['code_artifact'])
    .filter((path): path is string => typeof path === 'string' && path !== '');
}

/** 写评审报告：绑定真实 `automationReviewInputHash`，不直接改任何审批状态。 */
function writeReviewReport(
  runDir: string,
  planRelative: string,
  targetArtifacts: string[],
): string {
  const input = automationReviewInputHash(runDir);
  assert.ok(input.hash !== null, `评审输入缺失：${input.missing.join(', ')}`);
  const planArtifactType = planRelative.endsWith(
    'automation-plan-incremental-ir.json',
  )
    ? 'automation_plan_incremental_ir'
    : 'automation_plan_ir';
  const report: Dict = {
    artifact_id: 'ARR-REAL-E2E',
    artifact_type: 'automation_review_report',
    schema_version: '1.0',
    project_id: PROJECT_ID,
    task_id: TASK_ID,
    source_refs: [
      { artifact_type: planArtifactType, path: planRelative.split('\\').join('/') },
    ],
    created_by: 'test-fixture',
    created_at: FIXED_TIME,
    version: 1,
    content_hash: '',
    status: 'draft',
    quality_status: 'pending',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: input.hash,
    findings: [],
    target_artifacts: [...targetArtifacts].sort(),
    checked_at: FIXED_TIME,
  };
  report['content_hash'] = computeContentHash(report);
  writeJsonAtomic(input.path, report);
  return input.hash;
}

/** 用确定性通过实现替换脚手架 stub（assurance 必须无 stub）。 */
function executableImplementation(caseId: string): string {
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
    `    observed = {"case_id": ${literal}}`,
    `    assert observed["case_id"] == ${literal}`,
    '',
  ].join('\n');
}

async function fillPlanImplementations(runDir: string): Promise<void> {
  const plan = loadJson(join(runDir, PLAN_RELATIVE)) as Dict;
  for (const item of plan['items'] as Dict[]) {
    const caseId = String(item['case_id']);
    const artifact = String(item['code_artifact']);
    const target = join(
      runDir,
      'workspace',
      'code',
      ...artifact.split('/').filter((part) => part !== ''),
    );
    await writeFile(target, executableImplementation(caseId), 'utf8');
  }
}

interface DriveFullDeliveryOptions {
  provider?: 'mock-pytest' | 'pytest-local';
  /** assurance scope 需要可执行实现，不能保留脚手架 stub。 */
  fillImplementations?: boolean;
}

/**
 * 完整交付链：derive → plan → scaffold → sync → validate → 契约执行 →
 * pre-review 审批 → 覆盖 → 评审 → E-G4 → post-review 审批 → E-G5。
 */
async function driveFullDelivery(
  runDir: string,
  options: DriveFullDeliveryOptions = {},
): Promise<void> {
  const provider = options.provider ?? 'mock-pytest';
  const derive = await expectCliJson([
    'derive-automation-design',
    '--run-dir',
    runDir,
    '--project',
    PROJECT_ID,
    '--task',
    TASK_ID,
    '--json',
  ]);
  assert.ok(derive['designPath'], 'derive 必须写出 automation-design-ir');

  const eg1 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-G1',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(eg1['status'], 'pass', String(eg1['blockers']));

  await expectCli([
    'plan-automation',
    '--run-dir',
    runDir,
    '--project',
    PROJECT_ID,
    '--task',
    TASK_ID,
  ]);
  await expectCli([
    'scaffold-automation',
    '--run-dir',
    runDir,
    '--project',
    PROJECT_ID,
    '--task',
    TASK_ID,
  ]);
  if (options.fillImplementations === true) {
    await fillPlanImplementations(runDir);
  }
  await expectCli(['sync-automation-code', '--run-dir', runDir]);
  await expectCli(['validate-code', '--run-dir', runDir]);

  const eg2 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-G2',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(eg2['status'], 'pass', String(eg2['blockers']));

  await expectCli([
    'execute-automation',
    '--run-dir',
    runDir,
    '--provider',
    provider,
  ]);
  const eg3 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-G3',
    '--run-dir',
    runDir,
    ...(provider === 'mock-pytest' ? ['--allow-mock'] : []),
    '--json',
  ]);
  assert.equal(eg3['status'], 'pass', String(eg3['blockers']));

  // 生产审批命令是唯一写 approved 的地方。
  const pre = await expectCliJson([
    'approve-automation-artifacts',
    '--run-dir',
    runDir,
    '--phase',
    'pre-review',
  ]);
  assert.equal(pre['status'], 'pass', String(pre['blockers']));

  await expectCli(['build-automation-coverage', '--run-dir', runDir]);

  writeReviewReport(runDir, PLAN_RELATIVE, planArtifacts(runDir));

  const eg4 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-G4',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(eg4['status'], 'pass', String(eg4['blockers']));

  const post = await expectCliJson([
    'approve-automation-artifacts',
    '--run-dir',
    runDir,
    '--phase',
    'post-review',
  ]);
  assert.equal(post['status'], 'pass', String(post['blockers']));

  const eg5 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(eg5['status'], 'pass', String(eg5['blockers']));
}

/** 给每个用例一条独立高风险义务，使增量收窄检查无法被共享义务掩盖。 */
function withPerCaseObligations(caseIr: Dict): {
  caseIr: Dict;
  obligations: Dict;
} {
  const document = clone(caseIr);
  const obligations: Dict[] = [];
  for (const testCase of document['test_cases'] as Dict[]) {
    const caseId = String(testCase['case_id']);
    const obligationId = `OBL-${caseId}`;
    testCase['coverage_obligation_ids'] = [obligationId];
    obligations.push({
      obligation_id: obligationId,
      risk_level: 'HIGH',
      statement: `cover ${caseId}`,
      case_ids: [caseId],
    });
  }
  return {
    caseIr: document,
    obligations: {
      artifact_id: 'COBIR-REAL-E2E',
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
    },
  };
}

/**
 * 从三用例基线派生增量运行：修改 001、保留 002、移除 003、新增 004。
 * 未变更用例保持逐字段一致（含逐条义务 ID），避免被误判为语义变更。
 */
function incrementalCaseIr(baselineCaseIr: Dict): {
  caseIr: Dict;
  obligations: Dict;
} {
  const byId = new Map<string, Dict>();
  for (const testCase of baselineCaseIr['test_cases'] as Dict[]) {
    byId.set(String(testCase['case_id']), testCase);
  }
  const changed = clone(byId.get('TC-E2E-001') as Dict);
  changed['title'] = 'create order (updated)';
  changed['change_status'] = 'MODIFIED';

  const unchanged = clone(byId.get('TC-E2E-002') as Dict);

  const added = clone(byId.get('TC-E2E-002') as Dict);
  added['case_id'] = 'TC-E2E-004';
  added['title'] = 'audit order';
  added['change_status'] = 'ADDED';
  added['coverage_obligation_ids'] = ['OBL-TC-E2E-004'];

  const document: Dict = {
    ...clone(baselineCaseIr),
    artifact_id: 'TCIR-REAL-E2E-INC',
    test_cases: [changed, unchanged, added],
  };

  const obligations = (['TC-E2E-001', 'TC-E2E-002', 'TC-E2E-004'] as const).map(
    (caseId) => ({
      obligation_id: `OBL-${caseId}`,
      risk_level: 'HIGH',
      statement: `cover ${caseId}`,
      case_ids: [caseId],
    }),
  );
  return {
    caseIr: document,
    obligations: {
      artifact_id: 'COBIR-REAL-E2E-INC',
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
    },
  };
}

const REAL_E2E_CASE_IR = loadJson(join(FIXTURES, 'test-case-ir.json')) as Dict;
const SCHEMAS = repoPath('schemas');

test('real-e2e fixtures are schema-valid', () => {
  assert.deepEqual(
    validateArtifact(
      REAL_E2E_CASE_IR,
      join(SCHEMAS, 'test-case-ir.schema.json'),
      SCHEMAS,
    ),
    [],
  );
  assert.deepEqual(
    validateArtifact(
      loadJson(join(FIXTURES, 'interface-ir.json')),
      join(SCHEMAS, 'interface-ir.schema.json'),
      SCHEMAS,
    ),
    [],
  );
});

test('real product path reaches E-G5, seal, publish and verify-lifecycle', async (t) => {
  const run = await initRealRun(t, {
    runId: 'RUN-E2E-FULL',
    scope: 'full',
    caseIr: clone(REAL_E2E_CASE_IR),
  });

  await driveFullDelivery(run.runDir);

  const baselineDir = join(run.dir, 'baseline');
  await expectCli([
    'seal-automation-baseline',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    baselineDir,
  ]);

  const targetRoot = join(run.dir, 'published');
  const published = await expectCliJson([
    'publish-automation-code',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    baselineDir,
    '--target-root',
    targetRoot,
    '--allow-contract',
    '--json',
  ]);
  assert.equal(published['status'], 'published', String(published['error']));
  assert.equal(published['assurance_scope'], 'contract');
  assert.equal(published['assurance_open'], true);

  // 发布只复制封存清单里的代码文件。
  const manifest = loadJson(
    join(baselineDir, 'automation-baseline-manifest.json'),
  ) as Dict;
  for (const file of manifest['code_files'] as Dict[]) {
    assert.ok(existsSync(join(targetRoot, String(file['path']))), file['path']);
  }

  // 审批写入生命周期台账，且使用 owning 口径哈希（不是通用信封哈希）。
  const runJson = loadJson(join(run.runDir, 'run.json')) as Dict;
  const ledger = runJson['artifacts'] as Dict[];
  for (const [name, kind] of [
    ['code-manifest.json', 'code_manifest'],
    ['execution-report-ir.json', 'execution_report'],
    ['automation-review-report.json', 'automation_review_report'],
    ['automation-coverage-ir.json', 'automation_coverage'],
  ] as const) {
    const artifact = loadJson(join(run.runDir, 'artifacts', name)) as Dict;
    assert.equal(artifact['status'], 'approved', `${name} 必须由审批命令批准`);
    const entry = ledger.find(
      (item) => item['path'] === `artifacts/${name}`,
    );
    assert.ok(entry, `${name} 必须登记到 run.json.artifacts`);
    assert.equal(
      entry['content_hash'],
      automationArtifactHash(kind, artifact),
      `${name} 台账哈希必须使用 owning 口径`,
    );
  }

  const verified = verifyLifecycle(run.runDir, { baselineDir });
  assert.deepEqual(verified['errors'], []);
  assert.equal(verified['status'], 'pass');
});

test('assurance branch uses real pytest evidence and rejects stubs', async (t) => {
  // 真实 pytest 不可用时干净跳过；验收缺口在最终报告中显式记录。
  const probe = spawnSync('python3', ['-m', 'pytest', '--version'], {
    encoding: 'utf8',
  });
  if (probe.status !== 0) {
    t.skip(
      'pytest unavailable in this environment; assurance real-pytest branch ' +
        'is not exercised (verified evidence + stub ban recorded as acceptance gap)',
    );
    return;
  }

  const perCase = withPerCaseObligations(clone(REAL_E2E_CASE_IR));
  const run = await initRealRun(t, {
    runId: 'RUN-E2E-ASSURANCE',
    scope: 'full',
    caseIr: perCase.caseIr,
    obligations: perCase.obligations,
    assuranceScope: 'assurance',
    adapter: 'pytest-local',
  });

  await driveFullDelivery(run.runDir, {
    provider: 'pytest-local',
    fillImplementations: true,
  });

  const coverage = loadJson(
    join(run.runDir, 'artifacts', 'automation-coverage-ir.json'),
  ) as Dict;
  assert.ok(
    Number(coverage['summary']['verified']) > 0,
    'assurance coverage must report verified evidence',
  );
  assert.equal(coverage['assurance_open'], false);

  const execution = loadJson(
    join(run.runDir, 'artifacts', 'execution-report-ir.json'),
  ) as Dict;
  const latest = (execution['runs'] as Dict[]).at(-1);
  assert.ok(latest, 'execution report must contain a run');
  assert.equal(latest['adapter'], 'pytest-local');
  assert.notEqual(latest['metadata']?.['mock'], true);

  // stub ban：把一条实现换回脚手架 stub 后，assurance E-G5 必须阻断。
  const plan = loadJson(join(run.runDir, PLAN_RELATIVE)) as Dict;
  const artifact = String((plan['items'] as Dict[])[0]['code_artifact']);
  await writeFile(
    join(
      run.runDir,
      'workspace',
      'code',
      ...artifact.split('/').filter((part) => part !== ''),
    ),
    'import pytest\n\n\ndef test_stub():\n    pytest.skip("stub: not implemented")\n',
    'utf8',
  );
  const stubGate = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G5',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  assert.notEqual(stubGate.status, 0);
  const stubResult = JSON.parse(stubGate.stdout) as Dict;
  assert.ok(
    (stubResult['blockers'] as string[]).some((blocker) =>
      blocker.startsWith('code_stub:'),
    ),
    (stubResult['blockers'] as string[]).join('; '),
  );
});

test('affected-only incremental path reaches E-C-G5 without publishing', async (t) => {
  // ---- 1. 完整基线：三用例 + 逐用例义务，走真实交付链并封存 ----
  const baselineInput = withPerCaseObligations(clone(REAL_E2E_CASE_IR));
  const baseline = await initRealRun(t, {
    runId: 'RUN-E2E-BASE',
    scope: 'full',
    caseIr: baselineInput.caseIr,
    obligations: baselineInput.obligations,
  });
  await driveFullDelivery(baseline.runDir);

  const baselineDir = join(baseline.dir, 'baseline');
  await expectCli([
    'seal-automation-baseline',
    '--run-dir',
    baseline.runDir,
    '--baseline-dir',
    baselineDir,
  ]);

  // ---- 2. 增量运行：fresh init-run，由生产种子从基线复制保留代码与清单 ----
  const incrementalInput = incrementalCaseIr(baselineInput.caseIr);
  const incremental = await initRealRun(t, {
    runId: 'RUN-E2E-INC',
    scope: 'incremental',
    caseIr: incrementalInput.caseIr,
    obligations: incrementalInput.obligations,
  });
  const manifestPath = join(
    incremental.runDir,
    'artifacts',
    'code-manifest.json',
  );
  // 种子前不存在 run-local 清单与代码；plan-incremental-automation 必须自己
  // 从封存基线播种，不能依赖测试手工复制。
  assert.equal(existsSync(manifestPath), false);
  assert.equal(
    existsSync(join(incremental.runDir, 'workspace', 'code')),
    false,
  );

  await expectCli([
    'derive-automation-design',
    '--run-dir',
    incremental.runDir,
    '--project',
    PROJECT_ID,
    '--task',
    TASK_ID,
  ]);
  await expectCli([
    'plan-automation',
    '--run-dir',
    incremental.runDir,
    '--project',
    PROJECT_ID,
    '--task',
    TASK_ID,
  ]);
  await expectCli([
    'automation-change-set',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
  ]);
  await expectCli([
    'plan-incremental-automation',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
  ]);

  // 生产种子必须从已批准基线复制 approved 清单与保留用例代码，才能证明增量
  // 路径确实把清单从 draft 重新批准，而不是“再次批准一个 already approved 对象”。
  const seededManifest = loadJson(manifestPath) as Dict;
  assert.equal(seededManifest['status'], 'approved', '增量种子清单应来自已批准基线');
  const incrementalPlan = loadJson(
    join(incremental.runDir, INCREMENTAL_PLAN_RELATIVE),
  ) as Dict;
  for (const entry of incrementalPlan['preserved'] as Dict[]) {
    assert.ok(
      existsSync(
        join(incremental.runDir, 'workspace', 'code', String(entry['code_artifact'])),
      ),
      `保留代码必须由生产种子复制：${entry['code_artifact']}`,
    );
  }

  const eg1 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-C-G1',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
    '--json',
  ]);
  assert.equal(eg1['status'], 'pass', String(eg1['blockers']));

  await expectCli([
    'scaffold-incremental-automation',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
  ]);
  await expectCli(['sync-automation-code', '--run-dir', incremental.runDir]);
  await expectCli(['validate-code', '--run-dir', incremental.runDir]);

  // 增量 scaffold 重写了受影响代码与清单哈希，必须把复制来的 approved
  // 清单重置成本次运行的 draft，等待生产审批重新批准。
  const scaffoldedManifest = loadJson(manifestPath) as Dict;
  assert.equal(scaffoldedManifest['status'], 'draft');
  assert.equal(scaffoldedManifest['quality_status'], 'pending');

  const eg2 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-C-G2',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
    '--json',
  ]);
  assert.equal(eg2['status'], 'pass', String(eg2['blockers']));

  // ---- 3. 只执行增量计划中的受影响用例 ----
  await expectCli([
    'execute-automation',
    '--run-dir',
    incremental.runDir,
    '--provider',
    'mock-pytest',
    '--plan',
    join(incremental.runDir, INCREMENTAL_PLAN_RELATIVE),
  ]);
  const execution = loadJson(
    join(incremental.runDir, 'artifacts', 'execution-report-ir.json'),
  ) as Dict;
  const runs = execution['runs'] as Dict[];
  const latest = runs[runs.length - 1];
  const executed = (latest['results'] as Dict[])
    .map((entry) => String(entry['case_id']))
    .sort();
  assert.deepEqual(executed, ['TC-E2E-001', 'TC-E2E-004']);

  const eg3 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-C-G3',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
    '--json',
  ]);
  assert.equal(eg3['status'], 'pass', String(eg3['blockers']));

  // ---- 4. 审批、评审与增量门禁链 ----
  const pre = await expectCliJson([
    'approve-automation-artifacts',
    '--run-dir',
    incremental.runDir,
    '--phase',
    'pre-review',
  ]);
  assert.equal(pre['status'], 'pass', String(pre['blockers']));
  // 生产审批证明真实的 draft → approved 迁移。
  assert.equal(
    (loadJson(manifestPath) as Dict)['status'],
    'approved',
    'pre-review 审批必须把增量清单从 draft 提升为 approved',
  );

  await expectCli([
    'build-automation-coverage',
    '--run-dir',
    incremental.runDir,
  ]);
  writeReviewReport(
    incremental.runDir,
    INCREMENTAL_PLAN_RELATIVE,
    planArtifacts(incremental.runDir, INCREMENTAL_PLAN_RELATIVE),
  );

  const eg4 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-C-G4',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
    '--json',
  ]);
  assert.equal(eg4['status'], 'pass', String(eg4['blockers']));

  const post = await expectCliJson([
    'approve-automation-artifacts',
    '--run-dir',
    incremental.runDir,
    '--phase',
    'post-review',
  ]);
  assert.equal(post['status'], 'pass', String(post['blockers']));

  const eg5 = await expectCliJson([
    'check-automation-gate',
    '--gate',
    'E-C-G5',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    baselineDir,
    '--json',
  ]);
  assert.equal(eg5['status'], 'pass', String(eg5['blockers']));

  // ---- 5. 只封存，不自动发布 ----
  const incrementalBaseline = join(incremental.dir, 'baseline-incremental');
  await expectCli([
    'seal-automation-baseline',
    '--run-dir',
    incremental.runDir,
    '--baseline-dir',
    incrementalBaseline,
    '--gate',
    'E-C-G5',
  ]);
  assert.equal(
    existsSync(join(incremental.runDir, 'artifacts', 'publish-record.json')),
    false,
    '增量封存不得写发布记录',
  );
  assert.equal(
    existsSync(join(incremental.dir, 'published')),
    false,
    '增量封存不得自动发布到目标仓库',
  );
});
