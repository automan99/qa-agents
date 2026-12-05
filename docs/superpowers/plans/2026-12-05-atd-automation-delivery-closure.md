# ATD 自动化可信闭环实施计划（批次 A：R-003 / R-005 / R-007）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让已验证的自动化代码可封存、可发布；让增量变更可独立门禁、可证明未受影响资产未变；让自动化能力有黄金参考和 conformance 防回归。

**Architecture:** 在现有 E1–E11 / E-G1–E-G4 之上增加 `capability_profile.automation`、E-G5/E-C-G5、封存与发布命令、E-C-G1–E-C-G4 增量门禁，以及 automation 黄金参考。工具平面继续是唯一裁决者；代码只从 staging workspace 复制到目标仓库。

**Tech Stack:** Node.js 20+、TypeScript、`node:test`、`tsx`、esbuild、JSON Schema（Ajv）、pytest（仅 `pytest-local` 子进程边界）。

**Spec:** `docs/superpowers/specs/2026-12-05-atd-automation-gap-closure-design.md`

**范围说明:** 本计划只覆盖批次 A。批次 B（R-001/R-002）、C（R-004）、D（R-008/R-010）在各自计划中实施；本计划不修改 `AUTO-*` 规则、经验检索、environment profile、控制台。

## Global Constraints

- 核心只跑 Node >= 20；不得在 `tools/atd/` 顶层 import Python。Python/pytest 只经 `execution_pytest.ts` 子进程边界。
- `test-case-ir`、`automation-design-ir`、`automation-plan-ir`、`code-manifest`、`execution-report-ir` 是唯一真相；代理只写草稿，ID/哈希/门禁/生命周期只由工具写。
- `automation.enabled=false` 或缺 `capability_profile` 的旧运行行为不变；新增字段全部可选。
- 生成、校验、执行只写 `<run>/workspace/code/`；E-G5/E-C-G5 前目标仓库不变。
- 发布只复制文件，不做 git 提交；目标路径必须在 `ATD_ALLOWED_ROOTS` 内。
- `pytest-local` 是本地子进程隔离，不是强沙箱；不得声称容器级隔离。
- 沿用 `writeJsonAtomic`、`sha256File`、`canonicalJson`、`runLock`、`recordGate`、`sealArtifact`。
- 测试命令：
  - `npm run test:atd`
  - `npm run typecheck`
  - `node --import tsx --test tools/atd/tests/<file>.test.ts`

## Review Focus

以下条件最容易在实施时被忽略；每个 owning task 必须有对应测试：

1. 自动化产物批准/发布必须走 E-G4/E-G5（或 E-C-G4/E-C-G5），不能沿用设计 G4/G5 → Task 2。
2. 增量运行必须用 E-C 门禁；把 E-G4/E-G5 用在增量上会错误放行 → Task 2、Task 10。
3. 发布遇到目标文件哈希不同且无 `--force` 时必须阻断；半失败要写 `publish_failed` → Task 5。
4. `assurance_scope=assurance` 时 mock 证据必须阻断；contract scope 必须写 `verified=false` / `assurance_open` → Task 3、Task 10。
5. 黄金参考任一代码/执行/评审哈希被篡改时，评估与 conformance 必须失败 → Task 13、Task 14。

---

## Task 0: 记录基线

**Files:** 无

- [ ] **Step 0.1: 运行现有测试并记录结果**

Run:
```bash
npm run test:atd
npm run typecheck
```

Expected: 记录当前失败项。若已有失败，先不修；后续任务只对自己引入的失败负责。

- [ ] **Step 0.2: 记录现有自动化 e2e 通过**

Run:
```bash
node --import tsx --test tools/atd/tests/test_automation_e2e.test.ts tools/atd/tests/test_execution_e2e.test.ts
```

Expected: 全部 PASS。

---

## Task 1: automation profile 与门禁映射

**Files:**
- Create: `tools/atd/automation_profile.ts`
- Modify: `tools/atd/init_run.ts`
- Modify: `tools/atd/cli.ts`
- Modify: `tools/atd/migrate.ts`
- Test: `tools/atd/tests/test_automation_profile.test.ts`

**Interfaces:**
- Produces:
  - `export type AutomationScope = 'full' | 'incremental'`
  - `export type AutomationProfileSource = 'init-run' | 'plan-workflow' | 'derived' | 'migrate'`
  - `export interface AutomationProfile { enabled: boolean; scope: AutomationScope | 'off'; scenes: string[]; execution_adapter: string; profile_source: AutomationProfileSource }`
  - `export function readAutomationProfile(run: Record<string, unknown>): AutomationProfile | null`
  - `export function writeAutomationProfile(runDir: string, profile: AutomationProfile): AutomationProfile`
  - `export function ensureAutomationProfile(runDir: string, defaults: { enabled: boolean; scope: AutomationScope; scenes?: string[]; executionAdapter?: string; profileSource?: AutomationProfileSource }): AutomationProfile`
  - `export function automationGateFor(profile: AutomationProfile | null, stage: 'approval' | 'publish'): string | null`
- `init_run.ts`:
  - `export interface InitRunOptions { automation?: { enabled?: boolean; scope?: AutomationScope; scenes?: string[]; executionAdapter?: string } }`
  - `initRun(root, projectId, runId, docs, dag = 'first-design', options: InitRunOptions = {})`
- Consumes: `common.ts` 的 `loadJson`、`writeJsonAtomic`、`isDict`、`ValueError`。

- [ ] **Step 1: 写失败测试**

```ts
// tools/atd/tests/test_automation_profile.test.ts
test('initRun writes full/incremental automation profiles', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  await writeFile(doc, '# PRD', 'utf8');
  const full = initRun(dir.path, 'P1', 'RUN-FULL', [doc], 'first-design', {
    automation: { enabled: true, scope: 'full' },
  });
  const fullRun = await readJson(join(full, 'run.json')) as Dict;
  assert.deepEqual(fullRun['capability_profile']['automation'], {
    enabled: true, scope: 'full', scenes: ['common'],
    execution_adapter: 'pytest-local', profile_source: 'init-run',
  });
  const inc = initRun(dir.path, 'P1', 'RUN-INC', [doc], 'first-design', {
    automation: { enabled: true, scope: 'incremental' },
  });
  const incRun = await readJson(join(inc, 'run.json')) as Dict;
  assert.equal(automationGateFor(readAutomationProfile(incRun), 'approval'), 'E-C-G4');
  assert.equal(automationGateFor(readAutomationProfile(incRun), 'publish'), 'E-C-G5');
});

test('ensure is idempotent and does not overwrite an existing profile', async (t) => {
  // initRun without automation -> ensure(derived) writes full; second call keeps it
  // writeAutomationProfile preserves unrelated capability_profile keys
});

test('invalid scope fails closed', async (t) => {
  assert.throws(() => writeAutomationProfile(dir.path, {
    enabled: true, scope: 'nope' as never, scenes: ['common'],
    execution_adapter: 'pytest-local', profile_source: 'derived',
  }), ValueError);
});

test('migrate-run --apply backfills derived profile when automation artifacts exist', async (t) => {
  // create run dir + run.json + artifacts/automation-design-ir.json, then migrate_run(runDir, true)
  // assert capability_profile.automation.profile_source === 'migrate'
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_profile.test.ts`
Expected: FAIL，模块/字段不存在。

- [ ] **Step 3: 实现**

- `automation_profile.ts`：读取/校验 `run.capability_profile.automation`；缺省返回 null。
  写入前校验 `scope ∈ {off, full, incremental}`、`scenes` 为字符串数组、`execution_adapter` 非空。
  `automationGateFor`：`full` → `E-G4`/`E-G5`；`incremental` → `E-C-G4`/`E-C-G5`；`off`/null → null。
- `init_run.ts`：当 `options.automation` 提供时，在 run 对象加
  `capability_profile: { automation: { enabled, scope, scenes: ['common'], execution_adapter: 'pytest-local', profile_source: 'init-run' } }`。
- `cli.ts`：
  - `init-run` 增加 `--automation off|auto|full`（默认 `off`）与
    `--automation-scope full|incremental`（默认 `full`）；`enabled = automation !== 'off'`。
  - 新增 `set-automation-profile --run-dir --enabled true|false --scope full|incremental
    --scenes <name> --execution-adapter <name>`，调 `writeAutomationProfile`。
  - `derive-automation-design` 成功后，若 `run.json` 存在且没有 profile，调
    `ensureAutomationProfile(runDir, { enabled: true, scope: 'full', profileSource: 'derived' })`；
    已有 profile 不改。
- `migrate.ts` 的 `migrate_run(runDir, apply)`：`apply=true` 且缺少 profile、但存在
  `artifacts/automation-design-ir.json` 或 `artifacts/execution-report-ir.json` 时，写
  `enabled=true, scope='full', profile_source='migrate'`；不改其他字段。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_profile.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_profile.ts tools/atd/init_run.ts tools/atd/cli.ts tools/atd/migrate.ts tools/atd/tests/test_automation_profile.test.ts
git commit -m "feat(atd): add automation capability profile"
```

---

## Task 2: 生命周期门禁映射与自动化评审证据

**Files:**
- Modify: `tools/atd/lifecycle.ts`
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_automation_lifecycle.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `readAutomationProfile`、`automationGateFor`。
- Produces:
  - `export function approvalGateForRun(run: Record<string, unknown>): string`
  - `export function publishGateForRun(run: Record<string, unknown>): string`
  - `transitionArtifactInRun(runDir, artifactPath, target, qualityStatus?, gateOverride?: string | null)`（扩展现有第 5 个参数）
- Test helpers（定义在测试文件内）：
  - `makeRun(t, { scope })`：用 `initRun(..., { automation: { enabled: true, scope } })` 建 run，
    写一份 schema 合法的 `automation-review-report.json`（`verdict: 'pass'`、`findings: []`），
    返回 `{ runDir, artifact }`。
  - `writeGate(runDir, gate, status)`：写 `gates/<gate>.json` 并更新 `run.json.gates`。

- [ ] **Step 1: 写失败测试**

```ts
test('full automation approval requires E-G4 and publish requires E-G5', async (t) => {
  const run = await makeRun(t, { scope: 'full' });
  await writeGate(run.runDir, 'E-G4', 'pass');
  await writeGate(run.runDir, 'E-G5', 'pass');
  const artifact = join(run.runDir, 'artifacts', 'automation-review-report.json');
  assert.equal(transitionArtifactInRun(run.runDir, artifact, 'validating')['status'], 'validating');
  transitionArtifactInRun(run.runDir, artifact, 'review_pending');
  assert.equal(transitionArtifactInRun(run.runDir, artifact, 'approved', 'passed')['status'], 'approved');
  await rm(join(run.runDir, 'gates', 'E-G5.json'));
  assert.throws(() => transitionArtifactInRun(run.runDir, artifact, 'published'), /E-G5/);
});

test('incremental automation uses E-C-G4 / E-C-G5', async (t) => {
  const run = await makeRun(t, { scope: 'incremental' });
  await writeGate(run.runDir, 'E-G4', 'pass'); // must NOT be enough
  assert.throws(() => transitionArtifactInRun(run.runDir, run.artifact, 'approved', 'passed'), /E-C-G4/);
  await writeGate(run.runDir, 'E-C-G4', 'pass');
  assert.equal(transitionArtifactInRun(run.runDir, run.artifact, 'approved', 'passed')['status'], 'approved');
});

test('automation approval accepts automation-review-report, not design review-report', async (t) => {
  // artifact dir has automation-review-report.json verdict pass, no review-report.json
  // approved must succeed; replacing verdict with fail must throw
});

test('--gate override wins over profile-derived gate', async (t) => {
  // full run, only E-G4 pass, explicit gateOverride 'E-G4'
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_lifecycle.test.ts`
Expected: FAIL，映射仍走设计 G4/G5，评审证据找不到 automation report。

- [ ] **Step 3: 实现**

- `lifecycle.ts`：
  - `approvalGateForRun`：automation profile 存在且 enabled → `automationGateFor(profile, 'approval')`；
    否则 change → `C-G4`，其他 → `G4`。
  - `publishGateForRun`（原 `gateForRun`）：automation → `automationGateFor(profile, 'publish')`；
    否则 change → `C-G4`，其他 → `G5`。
  - `transitionArtifactInRun` 增加 `gateOverride`；非空时 approval/publish 都用它。
  - `reviewEvidenceErrors`：automation 运行（`readAutomationProfile(run)?.enabled`）时
    `expectedType = 'automation_review_report'`；校验 `verdict === 'pass'`、`findings` 中
    无 `severity: 'blocker'`；不要求 `review_status`；目标产物匹配沿用 `target_artifacts`。
- `cli.ts`：`transition-artifact` 增加 `--gate <gate>`，透传给 `transitionArtifactInRun`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_lifecycle.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/lifecycle.ts tools/atd/cli.ts tools/atd/tests/test_automation_lifecycle.test.ts
git commit -m "feat(atd): map automation lifecycle to E-G4/E-G5"
```

---

## Task 3: E-G5 发布门禁与共享测试夹具

**Files:**
- Create: `tools/atd/automation_publish_gate.ts`
- Modify: `tools/atd/automation_review.ts`（导出输入哈希）
- Modify: `tools/atd/execution_record.ts`（`requiredCaseIds` 过滤）
- Modify: `tools/atd/cli.ts`
- Test helper: `tools/atd/tests/automation_delivery_helpers.ts`
- Test: `tools/atd/tests/test_automation_eg5.test.ts`

**Interfaces:**
- `automation_review.ts` 新增：
  - `export interface AutomationReviewInput { hash: string | null; path: string; missing: string[] }`
  - `export function automationReviewInputHash(runDir: string): AutomationReviewInput`
- `execution_record.ts` 扩展：
  - `export interface ExecutionGateOptions { allowMock?: boolean; allowFlaky?: boolean; requiredCaseIds?: string[] }`
  - `checkExecutionGate(runDir, options)`：`requiredCaseIds` 存在时，`missing_result` 只检查这些用例。
- 新增：
  - `export interface AutomationPublishGateOptions { runDir: string; gate?: 'E-G5' | 'E-C-G5'; baselineDir?: string; requiredCaseIds?: string[]; assuranceScope?: 'contract' | 'assurance' }`
  - `export interface AutomationPublishGateResult { gate: string; status: 'pass' | 'fail'; blockers: string[]; warnings: string[]; checked_at: string; assurance_scope: string; assurance_open: boolean }`
  - `export function checkAutomationPublishGate(options: AutomationPublishGateOptions): AutomationPublishGateResult`
- Test helper:
  - `export async function buildDeliveryRun(t, options?: { assuranceScope?: 'contract' | 'assurance'; provider?: 'mock-pytest' | 'pytest-local'; priority?: string }): Promise<{ runDir: string; codeRoot: string; reviewHash: string }>`
  - 行为：复制 `tools/atd/tests/fixtures/automation/design/case-ir-basic.json` 与
    `interface-ir-orders.json`，依次 `deriveAutomationDesign`、`planAutomation`、
    `scaffoldAutomation`、`syncAutomationCode`、`validateCode`，用
    `recordExecution` 写执行结果（`provider` 默认：contract → `mock-pytest`，
    assurance → `pytest-local` 的录制夹具），调 `buildAutomationCoverage` 写
    `automation-coverage-ir`，写 `automation-review-report.json`（用
    `automationReviewInputHash`），写 E-G3（contract 时 `allowMock: true`）与 E-G4 gate，
    并把 `code-manifest`、`execution-report-ir`、`automation-review-report`、
    `automation-coverage-ir` 的 `status` 写成 `approved`（测试夹具直接构造已批准状态）。
  - `pytest-local` 分支只写录制结果，不真正启动 pytest；测试中视为记录证据，不当作真实执行。

- [ ] **Step 1: 写失败测试**

```ts
test('E-G5 passes a complete assurance run', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'pytest-local',
  });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_scope, 'assurance');
  assert.equal(result.assurance_open, false);
});

test('E-G5 blocks mock evidence in assurance scope', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'mock-pytest',
  });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.ok(result.blockers.includes('mock_evidence_requires_conformance'));
});

test('E-G5 contract scope allows mock but records assurance_open', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_open, true);
});

test('E-G5 blocks review hash mismatch, unapproved artifacts, and open decisions', async (t) => {
  // mutate review input_manifest_hash -> review_input_hash_mismatch
  // set code-manifest status draft -> artifact_not_approved
  // add decisions/open.json -> open_decision
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_eg5.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`checkAutomationPublishGate` 顺序：

1. 读 `run.json`；`readAutomationProfile(run)` 必须 enabled；`assurance_scope` 默认 `assurance`。
2. 取 `gate`（默认按 scope：full → E-G5，incremental → E-C-G5）。
3. 要求对应评审门禁（full → E-G4，incremental → E-C-G4）为 pass；读
   `automation-review-report.json`，`verdict === 'pass'`，无 blocker finding，
   `input_manifest_hash === automationReviewInputHash(runDir).hash`。
4. 调 `checkExecutionGate(runDir, { allowMock: scope === 'contract', requiredCaseIds })`；
   非 pass 的 blocker 全部上抛。
5. 调 `checkAutomationCodeGate(runDir)`；非 pass 的 blocker 全部上抛。
6. 读 `automation-coverage-ir.json`；assurance scope 下 HIGH/CRITICAL 义务必须
   `verified === true` 或有 waiver/manual 证据，否则 `coverage_unverified: <id>`。
7. 自动化产物（`code_manifest`、`execution_report_ir`、`automation_review_report`、
   `automation_coverage_ir`）的 `status` 必须是 `approved`（缺失的产物按流程要求）。
8. `listDecisions(runDir, { status: 'open' }).items.length === 0`，否则 `open_decision`。
9. contract scope：`assurance_open = true`；warnings 记录
   `contract_scope_does_not_assert_assurance`。
10. 返回结果；CLI 写 `gates/<gate>.json` 并 `recordGate`。

`automation_review.ts`：把现有 `expectedInputHash` 逻辑抽成
`automationReviewInputHash` 并复用；CLI 的 `_artifactHashForReview` 改为调用它。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_eg5.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_publish_gate.ts tools/atd/automation_review.ts tools/atd/execution_record.ts tools/atd/cli.ts tools/atd/tests/automation_delivery_helpers.ts tools/atd/tests/test_automation_eg5.test.ts
git commit -m "feat(atd): add E-G5 automation publish gate"
```

---

## Task 4: 封存自动化基线

**Files:**
- Create: `tools/atd/automation_baseline.ts`
- Create: `schemas/automation-baseline-manifest.schema.json`
- Modify: `tools/atd/lifecycle.ts`（`verifyLifecycle` 支持 automation manifest）
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_automation_baseline.test.ts`

**Interfaces:**
- Produces:
  - `export interface SealAutomationBaselineOptions { runDir: string; baselineDir: string; gate?: 'E-G5' | 'E-C-G5' }`
  - `export interface SealAutomationBaselineResult { baselineDir: string; manifestPath: string; manifest: Record<string, unknown> }`
  - `export function sealAutomationBaseline(options: SealAutomationBaselineOptions): SealAutomationBaselineResult`
- Manifest schema required: `artifact_type`, `baseline_id`, `run_id`, `created_at`, `files[]`,
  `code_files[]`, `code_manifest_hash`, `execution_report_hash`, `review_report_hash`,
  `environment_fingerprint`, `adapter`; optional `parent_baseline_id`, `change_set_hash`。

- [ ] **Step 1: 写失败测试**

```ts
test('seal writes manifest with code hashes and refuses a second seal', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const baseline = join(run.runDir, 'baseline');
  const sealed = sealAutomationBaseline({ runDir: run.runDir, baselineDir: baseline });
  assert.ok(existsSync(sealed.manifestPath));
  const manifest = await readJson(sealed.manifestPath) as Dict;
  assert.equal(manifest['code_files'].length > 0, true);
  for (const entry of manifest['code_files']) {
    assert.equal(sha256File(join(baseline, entry['source_path'])), entry['sha256']);
  }
  assert.throws(() => sealAutomationBaseline({ runDir: run.runDir, baselineDir: baseline }), /已存在/);
});

test('seal requires the matching gate to pass', async (t) => {
  // delete gates/E-G5.json -> throws /E-G5/
});

test('incremental seal records parent_baseline_id and change_set_hash', async (t) => {
  // full baseline + incremental run change-set -> manifest fields non-null
});

test('verify-lifecycle checks automation baseline manifest', async (t) => {
  // tamper a file -> verifyLifecycle(runDir, { baselineDir }) reports mismatch
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_baseline.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

- 读取 gate（`options.gate` 或按 profile 推导）；`gates/<gate>.json.status` 必须 `pass`。
- `baselineDir` 已存在 → `ValueError('基线已存在：...')`。
- 复制 `artifacts/*.json`（排除 `module-progress.json` 等 ancillary）到 `baseline/artifacts/`；
  复制 `workspace/code/` 到 `baseline/workspace/code/`。
- 计算每个文件 sha256；读 `code-manifest`、`execution-report-ir`、`automation-review-report`、
  `environment-profile-ir`（可选）与 `run.json` 的 provider/version。
- 写 `automation-baseline-manifest.json`；incremental 时从 `automation-change-set.json`
  读父基线路径并算 `change_set_hash`。
- `verifyLifecycle`：当 `baselineDir` 下有 `automation-baseline-manifest.json` 时，按其中
  `files[]` 复核哈希；没有时才回退 `manifest.json`。
- CLI 新增 `seal-automation-baseline --run-dir --baseline-dir [--gate E-G5|E-C-G5] --json`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_baseline.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_baseline.ts schemas/automation-baseline-manifest.schema.json tools/atd/lifecycle.ts tools/atd/cli.ts tools/atd/tests/test_automation_baseline.test.ts
git commit -m "feat(atd): seal automation baselines"
```

---

## Task 5: 发布自动化代码

**Files:**
- Create: `tools/atd/automation_publish.ts`
- Create: `schemas/publish-record.schema.json`
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_automation_publish.test.ts`

**Interfaces:**
- Produces:
  - `export interface PublishAutomationCodeOptions { runDir: string; baselineDir: string; targetRoot: string; force?: boolean; dryRun?: boolean }`
  - `export interface PublishAutomationCodeResult { recordPath: string; record: Record<string, unknown> }`
  - `export function publishAutomationCode(options: PublishAutomationCodeOptions): PublishAutomationCodeResult`
- Record required: `artifact_type: 'publish_record'`, `run_id`, `baseline_id`, `target_root`,
  `published_at`, `published_by`, `status`, `files[]`（`source`, `target`, `source_hash`,
  `target_hash`, `action` ∈ `copied|unchanged|overwritten|failed`）。

- [ ] **Step 1: 写失败测试**

```ts
test('publish copies new files and records hashes', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const baseline = join(run.runDir, 'baseline');
  sealAutomationBaseline({ runDir: run.runDir, baselineDir: baseline });
  const target = join(run.runDir, 'target');
  const result = publishAutomationCode({ runDir: run.runDir, baselineDir: baseline, targetRoot: target });
  assert.equal(result.record['status'], 'published');
  for (const entry of result.record['files'] as Dict[]) {
    assert.equal(sha256File(entry['target']), entry['target_hash']);
  }
});

test('publish refuses to overwrite a different file without force', async (t) => {
  // pre-write target file with different bytes -> status publish_failed, action failed
});

test('publish --force overwrites and records overwritten', async (t) => {
  // same setup + force=true -> action overwritten
});

test('publish --dry-run writes no target files', async (t) => {
  // assert target dir absent/unchanged
});

test('publish rejects target outside ATD_ALLOWED_ROOTS', async (t) => {
  // set env before calling; expect ValueError / blocked record
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_publish.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

- 读 baseline manifest，逐文件校验 `sha256` 与 `baseline/` 内容一致。
- `checkPath(targetRoot, 'target_root')` 执行 `ATD_ALLOWED_ROOTS` 检查；目标路径必须
  `isWithin(targetRoot, target)`。
- 每个 `code_files[]`：目标不存在 → 复制；哈希相同 → `unchanged`；哈希不同且无 `force` →
  `failed` 并停止；有 `force` → 覆盖并记 `overwritten`。
- 复制到同目录临时文件后 `renameSync`，避免半写。
- `dryRun` 只计算 action，不写目标文件。
- 写 `publish-record.json` 到 run 的 `artifacts/`；失败时 `status: 'publish_failed'` 且
  `error` 非空，已复制文件保留并记录。
- CLI 新增 `publish-automation-code --run-dir --baseline-dir --target-root
  [--force] [--dry-run] --json`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_publish.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_publish.ts schemas/publish-record.schema.json tools/atd/cli.ts tools/atd/tests/test_automation_publish.test.ts
git commit -m "feat(atd): publish automation code from sealed baselines"
```

---

## Task 6: E-C-G1 变更集与增量计划门禁

**Files:**
- Create: `tools/atd/automation_change_gate.ts`
- Modify: `tools/atd/cli.ts`
- Test helper: `tools/atd/tests/automation_change_helpers.ts`
- Test: `tools/atd/tests/test_automation_change_gate.test.ts`

**Interfaces:**
- `export type AutomationChangeGate = 'E-C-G1' | 'E-C-G2' | 'E-C-G3' | 'E-C-G4' | 'E-C-G5'`
- `export interface AutomationChangeGateOptions { runDir: string; baselineDir: string; changeSetPath?: string; allowMock?: boolean; allowFlaky?: boolean }`
- `export interface AutomationChangeGateResult { gate: string; status: 'pass' | 'fail'; blockers: string[]; warnings: string[]; checked_at: string }`
- `export function checkAutomationChangeGate(gate: AutomationChangeGate, options: AutomationChangeGateOptions): AutomationChangeGateResult`
- Test helper:
  - `export async function buildIncrementalRun(t, options?: { execute?: boolean; review?: boolean; provider?: 'mock-pytest' | 'pytest-local' }): Promise<{ runDir: string; baselineDir: string; affectedCaseIds: string[]; preservedPaths: string[]; removedPaths: string[] }>`
  - 行为：用 `buildDeliveryRun` 建 full baseline 并 `sealAutomationBaseline`；基于同一夹具
    新建 run，改 1 条用例、加 1 条、删 1 条；跑 `deriveAutomationDesign`、
    `planAutomation`、`buildAutomationChangeSet`、`planIncrementalAutomation`、
    `scaffoldIncrementalAutomation`、`syncAutomationCode`、`validateCode`；
    `execute` 为真时写受影响用例的执行结果；`review` 为真时写评审报告与 E-C-G4。

- [ ] **Step 1: 写失败测试**

```ts
test('E-C-G1 passes when change set covers added/changed/removed and unaffected hashes match', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  const result = checkAutomationChangeGate('E-C-G1', { runDir: run.runDir, baselineDir: baseline });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G1 blocks missing_code for changed cases', async (t) => {
  // remove run plan item for the changed case -> blocker includes missing_code: <case>
});

test('E-C-G1 blocks unaffected hash drift against baseline', async (t) => {
  // mutate an unaffected code file after change set -> blocker includes unaffected_hash_mismatch
});

test('E-C-G1 blocks missing incremental plan', async (t) => {
  // delete automation-plan-incremental-ir.json -> missing_incremental_plan
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

- 读 baseline `manifest.json` 并复核（没有则读 `automation-baseline-manifest.json`）。
- 读 `automation-change-set.json`；缺失时调 `buildAutomationChangeSet`（确定性，允许补建）。
- 读 `automation-plan-incremental-ir.json`；缺失 → `missing_incremental_plan`。
- 校验：`cases.added/changed/removed` 都在增量计划的 `items` 或 `removed_code` 中；
  `summary` 与明细一致；`warnings` 中 `missing_code:`、`code_changed_without_case_change:`
  是 blocker；`unmapped_artifact:` 是 warning。
- 对 `code.unaffected[]` 逐项比较当前 manifest 哈希与 `baseline_content_hash`；
  不一致 → `unaffected_hash_mismatch: <path>`。
- CLI `check-automation-gate` choices 增加 `E-C-G1`–`E-C-G5`，options 增加
  `--baseline-dir`、`--change-set`；调用 `checkAutomationChangeGate`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_change_gate.ts tools/atd/cli.ts tools/atd/tests/test_automation_change_gate.test.ts
git commit -m "feat(atd): add E-C-G1 incremental change gate"
```

---

## Task 7: E-C-G2 增量代码门禁

**Files:**
- Modify: `tools/atd/automation_change_gate.ts`
- Test: `tools/atd/tests/test_automation_change_gate.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('E-C-G2 passes when affected code validates and preserved hashes match', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t);
  const result = checkAutomationChangeGate('E-C-G2', { runDir: run.runDir, baselineDir: baseline });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G2 blocks a tampered preserved file', async (t) => {
  // append bytes to a preserved code file -> preserved_hash_mismatch: <path>
});

test('E-C-G2 blocks removed_code still present', async (t) => {
  // re-create a removed file -> removed_code_present: <path>
});

test('E-C-G2 blocks code validation blockers', async (t) => {
  // inject `assert True` into an affected file -> code_validation blocker
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: FAIL，E-C-G2 未实现。

- [ ] **Step 3: 实现**

- 调 `validateCode({ runDir })`；blockers 上抛为 `code_validation: <blocker>`。
- 读增量计划 `preserved[]`；每个 `code_artifact` 的当前 sha256 必须等于 `content_hash`，
  否则 `preserved_hash_mismatch: <path>`。
- 读增量计划 `removed_code[]`；文件仍存在 → `removed_code_present: <path>`。
- 受影响文件（`items[].code_artifact`）必须存在且非 stub（P0/P1 由 `validateCode` 负责）。
- 结果写 `gates/E-C-G2.json`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_change_gate.ts tools/atd/tests/test_automation_change_gate.test.ts
git commit -m "feat(atd): add E-C-G2 incremental code gate"
```

---

## Task 8: E-C-G3 回归执行门禁

**Files:**
- Modify: `tools/atd/automation_change_gate.ts`
- Modify: `tools/atd/execution_record.ts`（若 Task 3 未完成 `requiredCaseIds`）
- Test: `tools/atd/tests/test_automation_change_gate.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('E-C-G3 passes when affected cases have results and unaffected have baseline proof', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true });
  const result = checkAutomationChangeGate('E-C-G3', { runDir: run.runDir, baselineDir: baseline });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G3 blocks a missing affected-case result', async (t) => {
  // remove one affected case from execution report -> missing_result: <case>
});

test('E-C-G3 blocks when unaffected baseline proof is absent', async (t) => {
  // delete code.unaffected from change set -> unaffected_proof_missing
});

test('E-C-G3 blocks mock evidence when allowMock is false', async (t) => {
  // result.blockers includes mock_evidence_requires_conformance
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: FAIL，E-C-G3 未实现。

- [ ] **Step 3: 实现**

- 读增量计划 `affected_case_ids`；调 `checkExecutionGate(runDir,
  { allowMock, allowFlaky, requiredCaseIds: affected_case_ids })`；blockers 上抛。
- 读 change set `code.unaffected[]`；每一组 `(path, baseline_content_hash)` 必须能在
  baseline manifest 中找到且哈希一致；缺失 → `unaffected_proof_missing: <path>`。
- 不在增量计划中的用例不要求结果；不得把「未受影响」算作「已重跑」。
- 结果写 `gates/E-C-G3.json`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_change_gate.ts tools/atd/execution_record.ts tools/atd/tests/test_automation_change_gate.test.ts
git commit -m "feat(atd): add E-C-G3 regression execution gate"
```

---

## Task 9: E-C-G4 回归评审门禁

**Files:**
- Modify: `tools/atd/automation_change_gate.ts`
- Modify: `tools/atd/automation_review.ts`（`requiredCaseIds` 过滤）
- Test: `tools/atd/tests/test_automation_change_gate.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('E-C-G4 passes when the review covers affected cases and hashes match', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true, review: true });
  const result = checkAutomationChangeGate('E-C-G4', { runDir: run.runDir, baselineDir: baseline });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G4 blocks a review hash mismatch', async (t) => {
  // mutate review input_manifest_hash -> review_input_hash_mismatch
});

test('E-C-G4 blocks a blocker finding', async (t) => {
  // add finding severity blocker -> review_finding_blocker
});

test('E-C-G4 blocks when review target does not include an affected code file', async (t) => {
  // remove a code file from target_artifacts -> review_target_missing: <path>
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: FAIL，E-C-G4 未实现。

- [ ] **Step 3: 实现**

- 扩展 `checkAutomationReviewGate(runDir, options?: { requiredCaseIds?: string[] })`：
  `requiredCaseIds` 存在时，`case_not_passed` 只检查这些用例。
- E-C-G4 调该函数；blockers 上抛。
- 校验 `automation-review-report.target_artifacts` 包含增量计划中所有受影响
  `code_artifact`；缺失 → `review_target_missing: <path>`。
- 结果写 `gates/E-C-G4.json`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_change_gate.ts tools/atd/automation_review.ts tools/atd/tests/test_automation_change_gate.test.ts
git commit -m "feat(atd): add E-C-G4 regression review gate"
```

---

## Task 10: E-C-G5 增量封存门禁

**Files:**
- Modify: `tools/atd/automation_change_gate.ts`
- Modify: `tools/atd/automation_publish_gate.ts`
- Modify: `tools/atd/automation_baseline.ts`
- Test: `tools/atd/tests/test_automation_change_gate.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('E-C-G5 passes after E-C-G4 and affected execution evidence', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, { execute: true, review: true });
  const result = checkAutomationChangeGate('E-C-G5', { runDir: run.runDir, baselineDir: baseline });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
});

test('E-C-G5 blocks when E-C-G4 is missing', async (t) => {
  // delete gates/E-C-G4.json -> missing_gate: E-C-G4
});

test('E-C-G5 blocks unverified HIGH/CRITICAL affected obligations in assurance scope', async (t) => {
  // set one affected obligation verified=false, no waiver -> coverage_unverified
});

test('incremental seal writes parent_baseline_id and change_set_hash', async (t) => {
  const { run } = await buildIncrementalRun(t, { execute: true, review: true });
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: join(run.runDir, 'baseline-incremental'),
    gate: 'E-C-G5',
  });
  assert.ok(sealed.manifest['parent_baseline_id']);
  assert.ok(sealed.manifest['change_set_hash']);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: FAIL，E-C-G5 未实现。

- [ ] **Step 3: 实现**

- E-C-G5 复用 `checkAutomationPublishGate({ gate: 'E-C-G5', baselineDir,
  requiredCaseIds: affected_case_ids })`；要求 E-C-G4 pass。
- 覆盖检查只针对受影响义务；未受影响义务沿用基线状态。
- `sealAutomationBaseline` 在 `gate === 'E-C-G5'` 时从 `automation-change-set.json`
  读 `baseline_dir` 作为 `parent_baseline_id`，并写 `change_set_hash`。
- 发布仍不自动执行；E-C-G5 只到封存。
- 结果写 `gates/E-C-G5.json`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_change_gate.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/automation_change_gate.ts tools/atd/automation_publish_gate.ts tools/atd/automation_baseline.ts tools/atd/tests/test_automation_change_gate.test.ts
git commit -m "feat(atd): add E-C-G5 incremental seal gate"
```

---

## Task 11: 增量工作流接入 E-C 门禁

**Files:**
- Modify: `packaging/dsh/workflows/automation-change.workflow.js`
- Modify: `packaging/dsh/lib/tools.js`
- Modify: `orchestration/dag/automation-change.yaml`
- Test: `tools/atd/tests/test_automation_workflows.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('automation-change workflow calls E-C-G1..E-C-G5', () => {
  const source = readFileSync(repoPath('packaging/dsh/workflows/automation-change.workflow.js'), 'utf8');
  for (const gate of ['E-C-G1', 'E-C-G2', 'E-C-G3', 'E-C-G4', 'E-C-G5']) {
    assert.ok(source.includes(`--gate ${gate}`), gate);
  }
});

test('DSH gate tool accepts baseline_dir and change_set', () => {
  // inspect packaging/dsh/lib/tools.js for atd_check_automation_gate parameters
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_workflows.test.ts`
Expected: FAIL，工作流仍只调 E-G2/E-G3/E-G4。

- [ ] **Step 3: 实现**

- `automation-change.workflow.js`：
  - E-C1 后：`atd_check_automation_gate --gate E-C-G1 --baseline-dir <baseline> --run-dir <run>`；
  - E-C2/E-C3 后：E-C-G2；
  - E-C4 后：E-C-G3；
  - 评审后：E-C-G4；
  - 最后：E-C-G5，然后 `atd_seal_automation_baseline --gate E-C-G5 --baseline-dir <new>`。
  - 任一失败 `requirePass` 抛错，不继续。
- `tools.js` 的 `atd_check_automation_gate` 参数增加 `baseline_dir`、`change_set`；
  `buildArgs` 相应追加 `--baseline-dir` / `--change-set`。
- DAG notes 更新：E-C 门禁已实现；发布仍显式。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_workflows.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packaging/dsh/workflows/automation-change.workflow.js packaging/dsh/lib/tools.js orchestration/dag/automation-change.yaml tools/atd/tests/test_automation_workflows.test.ts
git commit -m "feat(dsh): gate automation-change with E-C-G1..E-C-G5"
```

---

## Task 12: 黄金参考夹具与构建脚本（contract scope）

**Files:**
- Create: `evaluation/golden-dataset/automation/fixture/test-case-ir.json`
- Create: `evaluation/golden-dataset/automation/fixture/interface-ir.json`
- Create: `evaluation/build_automation_golden.ts`
- Create: `evaluation/golden-dataset/automation/reference/AUTO-001/`（脚本生成）
- Test: `tools/atd/tests/test_automation_golden_builder.test.ts`

**Interfaces:**
- `build_automation_golden.ts` 导出 `export function buildAutomationGolden(outRoot: string): Record<string, unknown>`；
  使用临时 run 目录，生成后复制到 `outRoot`。
- 夹具：5–10 条 `P3` 用例，至少一条正常、一条边界、一条异常；`code-manifest` 允许
  低优先级 stub（E-G2 只告警）。

- [ ] **Step 1: 写失败测试**

```ts
test('golden builder produces contract reference with E-G1..E-G5 and assurance_open', async (t) => {
  const dir = await tempDir(t);
  const result = buildAutomationGolden(dir.path);
  for (const name of [
    'artifacts/test-case-ir.json',
    'artifacts/automation-design-ir.json',
    'artifacts/automation-plan-ir.json',
    'artifacts/code-manifest.json',
    'artifacts/execution-report-ir.json',
    'artifacts/automation-review-report.json',
    'artifacts/automation-coverage-ir.json',
    'gates/E-G1.json', 'gates/E-G2.json', 'gates/E-G3.json',
    'gates/E-G4.json', 'gates/E-G5.json',
  ]) {
    assert.ok(existsSync(join(dir.path, name)), name);
  }
  const run = await readJson(join(dir.path, 'run.json')) as Dict;
  assert.equal(run['assurance_scope'], 'contract');
  const coverage = await readJson(join(dir.path, 'artifacts', 'automation-coverage-ir.json')) as Dict;
  assert.equal(coverage['summary']['verified'], 0);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_golden_builder.test.ts`
Expected: FAIL，夹具/脚本不存在。

- [ ] **Step 3: 实现**

- 夹具用例使用 `P3`，`automation_bindings` 指向 `interface-ir.json` 中一个真实 operation。
- `buildAutomationGolden(outRoot)`：
  1. 创建临时 run，`run.json` 写 `assurance_scope: 'contract'`；
  2. `deriveAutomationDesign` → `planAutomation` → `scaffoldAutomation` →
     `syncAutomationCode` → `validateCode`；
  3. `recordExecution` 写 mock 结果（全部 passed）→ `checkExecutionGate(..., { allowMock: true })`
     写 E-G3；
  4. `automationReviewInputHash` 计算结果，写 `automation-review-report.json`
     （`verdict: pass`、`findings: []`、`input_manifest_hash`）→ E-G4；
  5. `buildAutomationCoverage`；`checkAutomationPublishGate({ gate: 'E-G5' })` → E-G5；
  6. `sealAutomationBaseline({ baselineDir: <temp>/baseline })`；
  7. 把 run 的 `artifacts/`、`gates/`、`workspace/code/`、`run.json`、
     `automation-baseline-manifest.json` 复制到 `outRoot`。
- 输出必须确定性：同输入两次构建的 `content_hash` 一致（时间戳字段除外）。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_golden_builder.test.ts`
Expected: PASS。

- [ ] **Step 5: 生成并提交参考目录**

Run:
```bash
node --import tsx evaluation/build_automation_golden.ts \
  --out evaluation/golden-dataset/automation/reference/AUTO-001
```

Expected: 生成参考目录；提交生成结果。

- [ ] **Step 6: Commit**

```bash
git add evaluation/golden-dataset/automation evaluation/build_automation_golden.ts tools/atd/tests/test_automation_golden_builder.test.ts
git commit -m "test(atd): add automation contract golden reference"
```

---

## Task 13: 黄金评估支持 automation

**Files:**
- Modify: `evaluation/run_golden_eval.ts`
- Modify: `evaluation/golden-dataset/corpus.yaml`
- Test: `tools/atd/tests/test_automation_golden_eval.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('golden eval evaluates AUTO-001 with E-G1..E-G5', async (t) => {
  const thresholds = JSON.parse(
    readFileSync(repoPath('evaluation', 'thresholds.json'), 'utf8'),
  );
  const result = evaluateSample('AUTO-001', repoPath('evaluation/golden-dataset/automation/reference/AUTO-001'), thresholds, 'automation');
  assert.equal(result['status'], 'pass', result['errors'].join('; '));
  assert.deepEqual(result['gates'], { 'E-G1': 'pass', 'E-G2': 'pass', 'E-G3': 'pass', 'E-G4': 'pass', 'E-G5': 'pass' });
});

test('golden eval fails when a code hash is tampered', async (t) => {
  // copy reference, mutate a code file, evaluate -> error includes hash mismatch
});

test('golden eval accepts contract scope with verified=0', async (t) => {
  // reference AUTO-001 is contract; must not require verified=true
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_golden_eval.test.ts`
Expected: FAIL，`kind: automation` 被跳过。

- [ ] **Step 3: 实现**

- `evaluateSample`：`kind === 'automation'` 时：
  - 必需产物：`test_case_ir`、`automation_design_ir`、`keyword_ir`、`automation_plan_ir`、
    `code_manifest`、`preflight_report_ir`、`execution_report_ir`、`flake_report_ir`、
    `automation_review_report`、`automation_coverage_ir`（preflight/flake 允许缺失时降级为警告，
    与现有参考保持一致）。
  - 门禁：`E-G1`–`E-G5`，用 `gates/<gate>.json` 或 run.json。
  - 校验：每个 `code-manifest` 文件哈希与 reference 目录一致；执行结果可追溯到
    `code_manifest_hash` / `env_fingerprint`；`assurance_scope=contract` 时
    `verified` 允许为 0，但必须 `assurance_open`。
  - 不跑设计指标。
- `runEvaluation`：接受 `kind === 'automation'`，不再只过滤 design/change。
- `corpus.yaml` 增加：

```yaml
- id: AUTO-001
  kind: automation
  domain: auto
  path: automation/reference/AUTO-001
  description: 自动化契约参考，覆盖 E-G1–E-G5 与封存。
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_golden_eval.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add evaluation/run_golden_eval.ts evaluation/golden-dataset/corpus.yaml tools/atd/tests/test_automation_golden_eval.test.ts
git commit -m "test(atd): evaluate automation golden reference"
```

---

## Task 14: Conformance 自动化不变量

**Files:**
- Modify: `conformance/run_conformance.ts`
- Test: `tools/atd/tests/test_automation_conformance.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('conformance passes the contract reference', async (t) => {
  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir', repoPath('evaluation/golden-dataset/automation/reference/AUTO-001'),
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('conformance rejects a tampered code hash', async (t) => {
  // copy reference, mutate code file, run -> non-zero, problem includes code hash mismatch
});

test('conformance rejects mock evidence counted as verified in assurance scope', async (t) => {
  // set assurance_scope=assurance on a copy with mock execution -> non-zero
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_conformance.test.ts`
Expected: FAIL，conformance 不检查自动化产物。

- [ ] **Step 3: 实现**

- 在 `conformance/run_conformance.ts` 增加 `checkAutomationInvariants(artifacts, runMetadata)`；
  仅当 artifacts 含 `automation_plan_ir` 或 `execution_report_ir` 时执行：
  1. 每个 `code-manifest` 文件存在且 `sha256File` 与 `content_hash` 一致；
  2. 每条执行结果可追溯到 `code_manifest_hash` / `env_fingerprint`；
  3. `assurance_scope=assurance` 时 mock 证据 → problem；`contract` 时
     `verified` 必须为 false 且 `assurance_open=true`；
  4. E-G5 通过 ⇒ 评审 `input_manifest_hash` 匹配、基线 manifest 存在且哈希可复核；
  5. HIGH/CRITICAL `verified=false`：assurance scope 必须有 waiver/manual 证据；
     contract scope 记录 `assurance_open`，不报错。
- 不把这些加进全局 `required_artifacts`，避免影响设计/变更运行。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_conformance.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add conformance/run_conformance.ts tools/atd/tests/test_automation_conformance.test.ts
git commit -m "test(atd): add automation conformance invariants"
```

---

## Task 15: 批 A 命令文档与 README 同步

**Files:**
- Modify: `README.md`
- Modify: `docs/automation-commands.md`（若不存在则创建）
- Test: `tools/atd/tests/test_automation_docs.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
test('README and command reference list batch-A commands', () => {
  for (const command of [
    'seal-automation-baseline',
    'publish-automation-code',
    'set-automation-profile',
  ]) {
    assert.ok(readFileSync(repoPath('README.md'), 'utf8').includes(command), command);
    assert.ok(readFileSync(repoPath('docs/automation-commands.md'), 'utf8').includes(command), command);
  }
});

test('README no longer says pytest execution is unimplemented', () => {
  const text = readFileSync(repoPath('README.md'), 'utf8');
  assert.equal(/未实现.*pytest.*执行|未实现 pytest/.test(text), false);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_automation_docs.test.ts`
Expected: FAIL，文档未更新。

- [ ] **Step 3: 实现**

- README：更新自动化状态；加入三条新命令；把「未实现」改为 E-G5 已实现、发布需显式执行；
  链接 `ROADMAP.md`。
- `docs/automation-commands.md`：为 `check-automation-gate --gate E-G5|E-C-G*`、
  `seal-automation-baseline`、`publish-automation-code`、`set-automation-profile` 写
  输入、输出、退出码。
- 不改 DAG 中与本批无关的未实现项。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_automation_docs.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add README.md docs/automation-commands.md tools/atd/tests/test_automation_docs.test.ts
git commit -m "docs(atd): document automation delivery commands"
```

---

## 最终验证

- [ ] **Step F1: 跑完整测试与类型检查**

Run:
```bash
npm run test:atd
npm run typecheck
```

Expected: 全部 PASS。

- [ ] **Step F2: 跑自动化黄金参考**

Run:
```bash
node --import tsx evaluation/run_golden_eval.ts \
  --runs-root evaluation/golden-dataset/automation/reference \
  --sample AUTO-001
```

Expected: `status: pass`。

- [ ] **Step F3: 跑 conformance**

Run:
```bash
node --import tsx conformance/run_conformance.ts \
  --run-dir evaluation/golden-dataset/automation/reference/AUTO-001
```

Expected: exit 0。

## 后续计划

批次 B（R-001/R-002）、C（R-004）、D（R-008/R-010）分别编写独立实施计划；本计划完成后不自动进入下一批。
