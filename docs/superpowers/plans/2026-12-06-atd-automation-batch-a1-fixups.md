# ATD 自动化批次 A.1 可信闭环修复实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让自动化的真实产品路径可达：`init-run --automation full` → 设计/规划/代码/执行/评审 → 生产审批 → E-G5/E-C-G5 → 封存 → 发布 → `verify-lifecycle`；关闭最终评审的 4 Critical 与 12 Important。

**Architecture:** 在现有 E1–E11、E-G1–E-G5、E-C-G1–E-C-G5 上补三件事：正常入口启用 automation profile；生产级自动化产物审批（复用各 owning module 的哈希口径和正确顺序）；把门禁、增量执行、覆盖证据、发布与评估的证据链收口。测试不得再直接写 `status: approved`，必须以真实 lifecycle 路径走通。

**Tech Stack:** Node.js 20+、TypeScript、`node:test`、`tsx`、Ajv、JSON Schema；Python/pytest 仅经 `execution_pytest.ts` 子进程边界。

**Spec:** `docs/superpowers/specs/2026-12-05-atd-automation-gap-closure-design.md`
**Final review:** `.superpowers/sdd/2026-12-05-atd-automation-delivery-closure/final-review-notes.md`
**Roadmap:** `ROADMAP.md` R-012–R-025
**Base:** `1d5368c`（批次 A 的最后一个提交；A.1 从这里开始）

## Global Constraints

- Node >= 20；核心工具平面不得 import Python。
- `init-run` 在 `--automation off`（或省略）时不写 `capability_profile`；`auto|full` 写 enabled profile。
- 测试不得直接写 `approved`；必须调用生产审批命令或真实 lifecycle。
- 自动化产物的 `content_hash` 必须由各 owning module 的口径计算：`manifestContentHash`、`executionReportContentHash`、`automationCoverageContentHash`、评审报告用 `computeContentHash`。
- 门禁只由工具平面计算；自动化产物不得用设计 `G4/G5/C-G4` 批准或发布。
- 增量执行只跑 affected 用例；未受影响用例只以基线哈希证明。
- 发布只复制文件；contract 基线默认阻断，需显式 `--allow-contract`。
- 沿用 `writeJsonAtomic`、`sha256File`、`canonicalJson`、`runLock`、`recordGate`、`sealArtifact`。
- 测试命令：
  - `node --import tsx --test tools/atd/tests/<file>.test.ts`
  - `npm run typecheck`
  - `npm run test:atd`（当前环境有 21 个 base-identical 环境失败，见备注）

## Review Focus

1. `init-run` 省略 automation 时不产生 profile；`--automation full` 的 run 能从真实入口到达 E-G5，不再 `automation_not_enabled`。
2. 审批命令按正确顺序与 owning hash 口径批准；评审 input hash 在审批后保持稳定；不存在测试直改 `approved` 的路径。
3. `transition-artifact --gate` 不能选择设计门禁；已有自动化产物时 profile 不能静默降级。
4. 只执行 affected 用例的增量运行能通过 E-C-G3/E-C-G4；每用例独立义务的夹具不再掩盖问题。
5. `publish` 后 `verify-lifecycle` 通过；contract 基线默认不能发布。

---

## Task 0: 记录基线

**Files:** 无

- [ ] **Step 0.1: 记录当前聚焦套件**

Run:
```bash
node --import tsx --test tools/atd/tests/test_automation_eg5.test.ts tools/atd/tests/test_automation_change_gate.test.ts tools/atd/tests/test_automation_baseline.test.ts tools/atd/tests/test_automation_publish.test.ts tools/atd/tests/test_automation_golden_builder.test.ts tools/atd/tests/test_automation_golden_eval.test.ts tools/atd/tests/test_automation_conformance.test.ts
```

Expected: 记录通过数；本计划的每个任务只对自己引入的失败负责。

- [ ] **Step 0.2: 记录全量测试环境限制**

Run:
```bash
npm run test:atd > /tmp/atd-a1-baseline.log 2>&1; echo EXIT:$?
```

Expected: 记录实际结果；若出现 21 个 base-identical 失败或 149 退出，在最终报告中注明环境限制，不声称全绿。

---

## Task 1: R-012 正常入口启用 automation

**Files:**
- Modify: `tools/atd/cli.ts`
- Modify: `tools/atd/init_run.ts`
- Modify: `packaging/dsh/lib/tools.js`
- Modify: `tools/atd/workflow_router.ts`（或 `plan-workflow` 的 profile 写入点）
- Test: `tools/atd/tests/test_automation_entry.test.ts`

**Interfaces:**
- `initRun(root, projectId, runId, docs, dag, options)`：只有在 `options.automation?.enabled === true` 时写 `capability_profile.automation`；`off`/省略时不写。
- `init-run` CLI：`--automation off|auto|full` 省略或 `off` → 不传 automation options；`auto|full` → 传 enabled + scope。
- DSH `atd_init_run`：新增 `automation`（`off|auto|full`）与 `automation_scope`（`full|incremental`）参数，映射到 CLI。
- `plan-workflow` / `set-automation-profile`：在自动化 step 前写 enabled profile；已有自动化产物时不降级（Task 3 冻结）。

- [ ] **Step 1: 写失败测试**

```ts
test('init-run without automation writes no capability profile', async (t) => {
  const runDir = await initRunFixture(t, { automation: undefined });
  const run = await readJson(join(runDir, 'run.json'));
  assert.equal('capability_profile' in run, false);
});

test('init-run --automation full writes an enabled full profile', async (t) => {
  const runDir = await initRunFixture(t, { automation: 'full' });
  const run = await readJson(join(runDir, 'run.json'));
  assert.equal(run.capability_profile.automation.enabled, true);
  assert.equal(run.capability_profile.automation.scope, 'full');
});

test('DSH atd_init_run forwards automation and scope', async (t) => {
  // inspect tools.js buildArgs for --automation/--automation-scope
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_entry.test.ts`
Expected: FAIL；当前 `init-run` 总是写 disabled profile。

- [ ] **Step 3: 实现**

- `cli.ts`：只在 mode !== 'off' 时构造并传 `options.automation`；`off`/省略不传。
- `init_run.ts`：`options.automation` 不存在或 `enabled === false` 时不写 `capability_profile`。
- `tools.js`：`atd_init_run` 增加 `automation`、`automation_scope` 参数和 argv。
- `plan-workflow` / Run Router：自动化 step 前调用 `set-automation-profile --enabled true --scope full|incremental`；不要覆盖显式 off 的用户决策（由 decision 记录）。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_entry.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/cli.ts tools/atd/init_run.ts packaging/dsh/lib/tools.js tools/atd/workflow_router.ts tools/atd/tests/test_automation_entry.test.ts
git commit -m "fix(atd): enable automation through normal entry points"
```

---

## Task 2: R-013 自动化产物生产审批

**Files:**
- Create: `tools/atd/automation_approval.ts`
- Modify: `tools/atd/lifecycle.ts`
- Modify: `tools/atd/cli.ts`
- Modify: `packaging/dsh/workflows/automation-change.workflow.js`（审批步骤）
- Test: `tools/atd/tests/test_automation_approval.test.ts`

**Interfaces:**
- `export type AutomationArtifactKind = 'code_manifest' | 'execution_report' | 'automation_review_report' | 'automation_coverage'`
- `export function automationArtifactHash(kind, artifact): string`：code-manifest → `manifestContentHash`；execution-report → `executionReportContentHash`；coverage → `automationCoverageContentHash`；review → `computeContentHash`。
- `export function approveAutomationArtifacts(options: { runDir: string; profile: AutomationProfile; phases?: 'pre-review' | 'post-review' | 'all' }): { approved: string[]; blockers: string[] }`
  - `pre-review`：批准 code-manifest（需 E-G2 pass）和 execution-report（需 E-G3 pass）。
  - `post-review`：批准 review report 和 coverage（需 E-G4 pass）。
- `lifecycle.ts` 新增 `transitionAutomationArtifact(artifact, kind, target, qualityStatus)`：状态迁移但不使用通用 `computeContentHash` 重封存；用 `automationArtifactHash` 校验/写入。
- CLI：`approve-automation-artifacts --run-dir [--phase pre-review|post-review|all] --json`。
- 工作流顺序：E-G2/E-G3 → `pre-review` 审批 → 写评审 → E-G4 → `post-review` 审批 → E-G5/E-C-G5 → seal。

- [ ] **Step 1: 写失败测试**

```ts
test('pre-review approval approves manifest and execution with owning hashes', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const result = approveAutomationArtifacts({ runDir: run.runDir, profile: fullProfile, phases: 'pre-review' });
  assert.deepEqual(result.blockers, []);
  const manifest = await readJson(join(run.runDir, 'artifacts/code-manifest.json'));
  assert.equal(manifest.status, 'approved');
  assert.equal(manifest.content_hash, manifestContentHash(manifest));
});

test('approval before review keeps the review input hash stable', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  approveAutomationArtifacts({ runDir: run.runDir, profile: fullProfile, phases: 'pre-review' });
  const before = automationReviewInputHash(run.runDir).hash;
  const review = await writeReviewReport(run.runDir); // real hash
  approveAutomationArtifacts({ runDir: run.runDir, profile: fullProfile, phases: 'post-review' });
  assert.equal(automationReviewInputHash(run.runDir).hash, before);
  assert.equal(review.input_manifest_hash, before);
});

test('approval refuses to use the generic lifecycle recipe for automation artifacts', async (t) => {
  // transitionArtifact on code-manifest must not overwrite its owning hash
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_approval.test.ts`
Expected: FAIL，命令不存在。

- [ ] **Step 3: 实现**

- 导出/复用三个 owning hash 函数（Task 12 已导出同名函数）。
- `automation_approval.ts`：按 phase 校验对应 gate 文件 pass，读取产物，校验当前 `content_hash` 等于 owning recipe，迁移到 `approved`（`quality_status: passed`），用 owning recipe 重算并写回。
- `lifecycle.ts`：新增 automation 专用迁移函数；`transition-artifact` 对自动化产物拒绝 generic reseal，提示使用审批命令。
- 工作流在写评审前调用 `pre-review`，在 E-G4 后调用 `post-review`；文档同步。
- 禁止测试直接写 `status: approved`；把现有 `automation_delivery_helpers`/`automation_change_helpers` 改为调用审批命令。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_approval.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_approval.ts tools/atd/lifecycle.ts tools/atd/cli.ts packaging/dsh/workflows/automation-change.workflow.js tools/atd/tests/test_automation_approval.test.ts tools/atd/tests/automation_delivery_helpers.ts tools/atd/tests/automation_change_helpers.ts
git commit -m "feat(atd): add production approval for automation artifacts"
```

---

## Task 3: R-014 生命周期门禁防绕过

**Files:**
- Modify: `tools/atd/lifecycle.ts`
- Modify: `tools/atd/cli.ts`
- Modify: `tools/atd/automation_profile.ts`
- Test: `tools/atd/tests/test_automation_gate_policy.test.ts`

**Interfaces:**
- `export function allowedGatesForRun(run, artifactType, stage: 'approval' | 'publish'): string[]`
  - 自动化产物：full → `['E-G4']`/`['E-G5']`；incremental → `['E-C-G4']`/`['E-C-G5']`。
  - 设计/变更产物保持原映射。
- `transitionArtifactInRun`：`gateOverride` 必须属于 `allowedGatesForRun`，否则 `ValueError`。
- `setAutomationProfile`：若 run 已存在自动化产物，拒绝把 enabled 改为 false 或 scope 改为 off；需要人工 decision/force 才能覆盖。

- [ ] **Step 1: 写失败测试**

```ts
test('design G4 cannot approve an automation artifact', async (t) => {
  const run = await makeFullAutomationRun(t);
  await writeGate(run.runDir, 'G4', 'pass');
  assert.throws(() => transitionArtifactInRun(run.runDir, run.reviewPath, 'approved', 'passed', 'G4'), /不允许/);
});

test('E-C-G5 cannot approve a full-scope automation artifact', async (t) => {
  // allowedGatesForRun(full, review, approval) must not include E-C-G5
});

test('set-automation-profile cannot disable a run with automation artifacts', async (t) => {
  const run = await makeFullAutomationRun(t);
  assert.throws(() => setAutomationProfile(run.runDir, { enabled: false, scope: 'off' }), /已存在自动化产物/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_gate_policy.test.ts`
Expected: FAIL，`--gate` 无限制、profile 可降级。

- [ ] **Step 3: 实现**

- `allowedGatesForRun` 按 profile scope + artifact type + stage 返回允许集合。
- `transitionArtifactInRun` 校验 override；CLI `--gate` choices 与运行时校验双重限制。
- `set-automation-profile` 检查 `artifacts/automation-design-ir.json`/`execution-report-ir.json` 等；存在则拒绝降级/关闭，除非 `--force` 且记录 decision。
- 设计/变更运行保持原行为。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_gate_policy.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/lifecycle.ts tools/atd/cli.ts tools/atd/automation_profile.ts tools/atd/tests/test_automation_gate_policy.test.ts
git commit -m "fix(atd): prevent lifecycle gate and profile bypass"
```

---

## Task 4: R-015 增量执行与覆盖收窄

**Files:**
- Modify: `tools/atd/execution_pytest.ts` / `tools/atd/execution_record.ts`
- Modify: `tools/atd/cli.ts`
- Modify: `tools/atd/automation_review.ts`
- Modify: `packaging/dsh/workflows/automation-change.workflow.js`
- Test: `tools/atd/tests/test_automation_incremental_execution.test.ts`

**Interfaces:**
- `execute-automation --plan <path>`（默认完整 plan；增量工作流传 `artifacts/automation-plan-incremental-ir.json`）。
- `recordExecution({ runDir, raw, planPath? })`：按给定 plan 的 items 生成/校验结果。
- `checkAutomationReviewGate(runDir, { requiredCaseIds })`：覆盖率检查只要求 affected 义务；未受影响义务用基线覆盖补全或不参与。
- 工作流增量执行调用 `--plan <incremental-plan>`。

- [ ] **Step 1: 写失败测试**

```ts
test('incremental execution runs only affected cases', async (t) => {
  const run = await buildPerCaseObligationIncrementalRun(t);
  const report = await executeIncremental(run.runDir, run.incrementalPlanPath);
  assert.deepEqual(Object.keys(report.results).sort(), run.affectedCaseIds.sort());
});

test('affected-only incremental run passes E-C-G3 and E-C-G4', async (t) => {
  const run = await buildPerCaseObligationIncrementalRun(t, { execute: 'affected-only' });
  assert.equal(checkAutomationChangeGate('E-C-G3', ...).status, 'pass');
  assert.equal(checkAutomationChangeGate('E-C-G4', ...).status, 'pass');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_incremental_execution.test.ts`
Expected: FAIL，执行读完整 plan；E-C-G4 检查全部义务。

- [ ] **Step 3: 实现**

- 执行适配器/record 增加 plan path；只跑 plan items；缺结果时只对 required 集报错。
- `checkAutomationReviewGate` 的 coverage 检查按 `requiredCaseIds` 收窄到相关义务；或把基线中未受影响义务合并为 covered。
- 工作流增量执行使用增量 plan。
- 夹具改为每用例独立义务，避免共享 `OBL-AUTO-001` 掩盖。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_incremental_execution.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/execution_pytest.ts tools/atd/execution_record.ts tools/atd/cli.ts tools/atd/automation_review.ts packaging/dsh/workflows/automation-change.workflow.js tools/atd/tests/test_automation_incremental_execution.test.ts
git commit -m "fix(atd): execute and review only affected incremental cases"
```

---

## Task 5: R-016 assurance 代码状态与 stub 禁入

**Files:**
- Modify: `tools/atd/code_validate.ts`
- Modify: `tools/atd/code_sync.ts`
- Modify: `tools/atd/execution_record.ts`
- Modify: `tools/atd/automation_publish_gate.ts`
- Test: `tools/atd/tests/test_automation_code_status.test.ts`

**Interfaces:**
- `validateCode` 通过时把每个计划代码文件的 `status` 写为 `validated`（不改变哈希）。
- `recordExecution` 对 passed 用例的代码文件写 `verified`。
- E-G5 assurance：每个计划代码文件状态必须是 `validated|verified`，且不得包含 scaffold stub；contract 例外显式允许 stub 并记录 `assurance_open`。

- [ ] **Step 1: 写失败测试**

```ts
test('E-G5 assurance blocks a P3 stub baseline', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance', provider: 'pytest-local' });
  // replace a code file with pytest.skip("stub: not implemented")
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.ok(result.blockers.some((b) => b.includes('stub')));
});

test('validate and execution advance code statuses', async (t) => {
  // after validate: validated; after passed execution: verified
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_code_status.test.ts`
Expected: FAIL，状态只到 generated/scaffolded。

- [ ] **Step 3: 实现**

- `validateCode` 更新 manifest 状态；`recordExecution` 更新 passed 文件为 `verified`。
- E-G5 assurance 检查状态和非 stub；contract 记录例外。
- 保持哈希不变，只改状态。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_code_status.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/code_validate.ts tools/atd/code_sync.ts tools/atd/execution_record.ts tools/atd/automation_publish_gate.ts tools/atd/tests/test_automation_code_status.test.ts
git commit -m "fix(atd): require validated code and block assurance stubs"
```

---

## Task 6: R-017 覆盖证据锚定

**Files:**
- Modify: `tools/atd/automation_publish_gate.ts`
- Modify: `tools/atd/automation_coverage.ts`
- Test: `tools/atd/tests/test_automation_coverage_evidence.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('covered disposition is not accepted as waiver/manual evidence', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'assurance' });
  setObligation(run, 'HIGH', { verified: false, disposition: 'covered' });
  assert.ok(checkAutomationPublishGate({ runDir: run.runDir }).blockers.some((b) => b.includes('coverage_unverified')));
});

test('coverage summary must match details', async (t) => {
  // mutate summary only -> blocker
});

test('coverage content hash must match the file', async (t) => {
  // mutate obligations without updating content_hash -> blocker
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_coverage_evidence.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 只接受 `waiver`/`manual` 证据（含 `manual_evidence`/责任人/时间）。
- 重算 `summary` 与明细一致；校验 coverage `content_hash` 与文件哈希；`source_refs` 非空。
- 保持 contract scope 的 `verified=false` 语义。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_coverage_evidence.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_publish_gate.ts tools/atd/automation_coverage.ts tools/atd/tests/test_automation_coverage_evidence.test.ts
git commit -m "fix(atd): anchor coverage evidence and summary"
```

---

## Task 7: R-018 增量门禁链新鲜度

**Files:**
- Modify: `tools/atd/automation_change_gate.ts`
- Modify: `tools/atd/cli.ts`（写 gate 时记录 input hash）
- Test: `tools/atd/tests/test_automation_chain_freshness.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('E-C-G5 rejects a stale E-C-G2 gate after a preserved file changes', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  // run E-C-G1..G5, then modify a preserved file and re-sync
  assert.ok(checkAutomationChangeGate('E-C-G5', { runDir: run.runDir, baselineDir: baseline }).blockers.some((b) => b.includes('stale')));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_chain_freshness.test.ts`
Expected: FAIL，E-C-G5 只看 gate 文件 pass。

- [ ] **Step 3: 实现**

- 每个 E-C 门禁结果写 `input_hash`（change-set、manifest、baseline、code hashes 的规范化哈希）。
- E-C-G5 重算并比较前四个 gate 的 `input_hash`；不一致报 `stale_gate: <gate>`。
- 补测试。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_chain_freshness.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_change_gate.ts tools/atd/cli.ts tools/atd/tests/test_automation_chain_freshness.test.ts
git commit -m "fix(atd): reject stale incremental gate chains"
```

---

## Task 8: R-019/R-020 publish 兼容与 contract 守卫

**Files:**
- Modify: `tools/atd/lifecycle.ts`（`ANCILLARY_FILES`）
- Modify: `tools/atd/automation_publish.ts`
- Modify: `tools/atd/cli.ts`
- Modify: `schemas/publish-record.schema.json`
- Test: `tools/atd/tests/test_automation_publish_lifecycle.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('publish then verify-lifecycle passes', async (t) => {
  const run = await sealedContractRun(t);
  publishAutomationCode({ runDir: run.runDir, baselineDir: run.baselineDir, targetRoot: run.target });
  assert.deepEqual(verifyLifecycle(run.runDir).errors, []);
});

test('contract baseline is blocked by default and allowed with --allow-contract', async (t) => {
  const run = await sealedContractRun(t);
  assert.throws(() => publishAutomationCode({ ... }), /contract/);
  assert.equal(publishAutomationCode({ ..., allowContract: true }).record.assurance_scope, 'contract');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_publish_lifecycle.test.ts`
Expected: FAIL，publish-record 触发未知状态；contract 可静默发布。

- [ ] **Step 3: 实现**

- `publish-record.json` 加入 `ANCILLARY_FILES`（或补完整 lifecycle 封套）。
- publish 读取 baseline `assurance_scope`；contract 默认阻断；`--allow-contract` 显式允许并记录 `assurance_scope`/`assurance_open`。
- 补 publish → verify-lifecycle 测试。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_publish_lifecycle.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/lifecycle.ts tools/atd/automation_publish.ts tools/atd/cli.ts schemas/publish-record.schema.json tools/atd/tests/test_automation_publish_lifecycle.test.ts
git commit -m "fix(atd): make publish lifecycle-safe and block contract by default"
```

---

## Task 9: R-021/R-022 baseline 路径与包含检查

**Files:**
- Modify: `evaluation/run_golden_eval.ts`
- Modify: `conformance/run_conformance.ts`
- Modify: `tools/atd/automation_change_gate.ts`
- Modify: `tools/atd/lifecycle.ts`
- Modify: `tools/atd/common.ts`（或新增 `safeJoinWithin`）
- Test: `tools/atd/tests/test_automation_baseline_paths.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('golden eval and conformance accept a baseline dir outside the run', async (t) => {
  const run = await productionSealedRun(t); // seal wrote to a separate baselineDir
  assert.equal(evaluateSample('AUTO-REAL', run.runDir, thresholds, 'automation', { baselineDir: run.baselineDir }).status, 'pass');
  assert.equal(runConformance(run.runDir, { baselineDir: run.baselineDir }).problems.length, 0);
});

test('baseline manifest paths with .. are rejected', async (t) => {
  // tamper files[].path to ../outside -> blocker
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_baseline_paths.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- eval/conformance 增加 `--baseline-dir`，默认先查 run 目录，再要求显式传入。
- 所有 manifest 消费方用 `isWithin` 校验 `files[].path`/`code_files[].source_path`；拒绝绝对路径和 `..`。
- 补测试。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_baseline_paths.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add evaluation/run_golden_eval.ts conformance/run_conformance.ts tools/atd/automation_change_gate.ts tools/atd/lifecycle.ts tools/atd/common.ts tools/atd/tests/test_automation_baseline_paths.test.ts
git commit -m "fix(atd): resolve baseline dirs and enforce path containment"
```

---

## Task 10: R-023 change-set 数组形状

**Files:**
- Modify: `tools/atd/automation_change_gate.ts`
- Test: `tools/atd/tests/test_automation_change_gate.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('non-array cases.added is an invalid change set', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  // set changeSet.cases.added = "TC-X"
  assert.ok(checkAutomationChangeGate('E-C-G3', { runDir: run.runDir, baselineDir: baseline }).blockers.includes('invalid_change_set'));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: FAIL，非数组被转成 `[]`。

- [ ] **Step 3: 实现**

- `cases.added`/`changed`/`removed`/`unchanged` 必须是字符串数组；否则 `invalid_change_set`。
- 更新 E-C-G3/E-C-G4 的 required 集推导，不能静默空集。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_change_gate.ts tools/atd/tests/test_automation_change_gate.test.ts
git commit -m "fix(atd): reject malformed change-set arrays"
```

---

## Task 11: R-024 真实端到端测试

**Files:**
- Create: `tools/atd/tests/test_automation_real_e2e.test.ts`
- Create: `tools/atd/tests/fixtures/automation/real-e2e/test-case-ir.json`
- Create: `tools/atd/tests/fixtures/automation/real-e2e/interface-ir.json`

**Interfaces:**
- 该测试从 `initRun`（`--automation full`）开始，复制一份 schema-valid `test-case-ir`，然后走 derive/plan/scaffold/sync/validate/execute（contract mock）/approval/E-G4/E-G5/seal/publish/verify-lifecycle。
- 测试中不得直接写 `status: approved`；必须调用审批命令。
- 另加一个增量分支：per-case obligations + affected-only execution → E-C-G1..G5 → seal；不自动 publish。

- [ ] **Step 1: 写失败测试**

```ts
test('real product path reaches E-G5, seal, publish and verify-lifecycle', async (t) => {
  const run = await startRealAutomationRun(t, { automation: 'full', assuranceScope: 'contract' });
  // derive -> plan -> scaffold -> sync -> validate -> execute mock
  approveAutomationArtifacts({ runDir: run.runDir, profile, phases: 'pre-review' });
  // write review with automationReviewInputHash
  // E-G4 -> post-review approval -> E-G5 -> seal
  publishAutomationCode({ ..., allowContract: true });
  assert.deepEqual(verifyLifecycle(run.runDir).errors, []);
});

test('affected-only incremental path reaches E-C-G5 without publishing', async (t) => {
  // per-case obligations; execute only affected; E-C-G1..G5; seal; no publish-record
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_real_e2e.test.ts`
Expected: FAIL，直到 Tasks 1–10 落地。

- [ ] **Step 3: 实现测试夹具与流程**

- 使用真实 CLI/工具函数；mock 仅用于 contract 执行证据，明确标记。
- 校验没有 `publish-record.json` 在增量分支。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_real_e2e.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/tests/test_automation_real_e2e.test.ts tools/atd/tests/fixtures/automation/real-e2e
git commit -m "test(atd): add real automation end-to-end delivery test"
```

---

## Task 12: R-025 DAG/文档一致

**Files:**
- Modify: `orchestration/dag/automation.yaml`
- Modify: `packaging/dsh/workflows/automation.workflow.js`
- Modify: `packaging/dsh/lib/automation-workflow.js`
- Modify: `README.md`
- Modify: `docs/automation-commands.md`
- Test: `tools/atd/tests/test_automation_workflows.test.ts` / docs test

- [ ] **Step 1: 写失败测试**

```ts
test('automation DAG and workflow docs no longer claim E-G5/publish unimplemented', () => {
  assert.equal(/尚未实现/.test(readFileSync(repoPath('orchestration/dag/automation.yaml'), 'utf8')), false);
});
test('incremental workflow meta includes E-C-G5 and seal phases', () => {
  assert.ok(readFileSync(repoPath('packaging/dsh/lib/automation-workflow.js'), 'utf8').includes('E-C-G5'));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_workflows.test.ts`
Expected: FAIL，DAG/workflow notes 仍有过期描述。

- [ ] **Step 3: 实现**

- 更新 DAG notes/gates（E-C-G5、seal 节点）、workflow meta phases、完整 workflow 的 E-G5/seal 说明。
- README/命令参考与实现一致。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_workflows.test.ts tools/atd/tests/test_automation_docs.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add orchestration/dag/automation.yaml packaging/dsh/workflows/automation.workflow.js packaging/dsh/lib/automation-workflow.js README.md docs/automation-commands.md tools/atd/tests/test_automation_workflows.test.ts
git commit -m "docs(atd): align DAG and workflow docs with A.1"
```

---

## 最终验证

- [ ] **Step F1: 运行聚焦自动化套件与 typecheck**

Run:
```bash
node --import tsx --test tools/atd/tests/test_automation_*.test.ts tools/atd/tests/test_execution_*.test.ts tools/atd/tests/test_code_*.test.ts tools/atd/tests/test_cli_automation.test.ts
npm run typecheck
```

Expected: 全部 PASS。

- [ ] **Step F2: 运行真实 E2E、黄金评估、conformance**

Run:
```bash
node --import tsx --test tools/atd/tests/test_automation_real_e2e.test.ts
node --import tsx evaluation/run_golden_eval.ts --runs-root evaluation/golden-dataset/automation/reference --sample AUTO-001
node --import tsx conformance/run_conformance.ts --run-dir evaluation/golden-dataset/automation/reference/AUTO-001
```

Expected: E2E PASS；`AUTO-001` pass；conformance exit 0。

- [ ] **Step F3: 记录全量测试环境限制**

Run:
```bash
npm run test:atd
```

Expected: 若仍有 base-identical 的 21 个环境失败或 149 退出，明确记录；不声称全绿。A.1 的合并依据是聚焦自动化套件 + 真实 E2E + golden/conformance，而不是全量环境。

## 后续

A.1 完成并复审通过后，再回到 `superpowers:finishing-a-development-branch` 决定合并/PR；批次 B/C/D 仍按 `ROADMAP.md` 独立排期。
