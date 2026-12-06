# ATD main × A.1 自动化整合实施计划（批次 A.2）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 A.1 的自动化 canonical 实现与 `main` 的并行自动化/控制台能力合成一条**可合入 main** 的实现：一套自动化模块、一套 schema/CLI、保留 main 的 environment-profile / case-set-manifest / keyword-registry / console workbench，并跑通全量、E2E、conformance、golden 与 console 测试。

**Architecture:** 从干净的 `main` 提交创建整合分支，合并 `fix/hitl-low-risk`（A.1）。冲突按「A.1 负责自动化信任链，main 负责非重叠产品能力」逐块裁决，**不使用 blanket ours/theirs**。完成后在整合分支做最终评审，再合入 main。

**Tech Stack:** Node.js 20+、TypeScript、`node:test`、tsx、Ajv、Fastify/React（console）。

**Spec:** `docs/superpowers/specs/2026-12-05-atd-automation-gap-closure-design.md`
**A.1 plan:** `docs/superpowers/plans/2026-12-06-atd-automation-batch-a1-fixups.md`
**Roadmap:** `ROADMAP.md` R-026–R-031
**A.1 branch:** `fix/hitl-low-risk` @ `0e43129`
**Main base (after R-030):** `main` 的干净提交（当前 `e3220b9`，但需先清掉未提交的 console/versions.lock 改动）

## Global Constraints

- **main 必须先干净**：R-030 完成前不开始合并；未提交的 `console/src/workbench.ts`、console 测试、`versions.lock` 由 main 所有者提交或另存，不卷进整合。
- **A.1 是自动化 canonical**：seal、publish、change gate、coverage、approval、profile、assurance scope 以 A.1 为准。
- **main 非重叠能力必须保留**：`environment_profile.ts`、`case_set_manifest.ts`、`keyword_registry.ts`、console workbench/product/run-gates。
- **禁止 blanket 冲突策略**：不允许 `git merge -X ours/theirs` 或整文件覆盖；共享文件逐 hunk 合并。
- **不削门禁**：A.1 的 E-G4/E-G5、E-C-G1–G5、审批、ledger、coverage/waiver、path containment 语义保持不变。
- **产物兼容**：main 的旧 `automation_baseline_ir` / `publish_record_ir` artifact_type 不再新写；如需读旧产物，加只读兼容或迁移，不新增第二真相源。
- 测试命令：
  - `npm run typecheck`
  - `npm run test:atd`
  - `npm --prefix console test`
  - `npm --prefix console/web test`
  - `npm --prefix console/web run build`
  - `node build.mjs --target all --out dist`（如仓库流程要求）

## Review Focus

1. 自动化模块/命令/schema 只保留一套；没有 `automation_change_gates.ts`（plural）或旧 `publish_record_ir` 写入路径。
2. main 的 environment-profile / case-set-manifest / keyword-registry / console workbench 在整合后仍可用，测试通过。
3. `cli.ts`/`validate.ts`/`lifecycle.ts`/`conformance` 的手工合并保留两边命令与检查，无重复命令名、无丢失 import。
4. A.1 的自动化信任链未被合并削弱：E2E、conformance、golden 仍通过。
5. main 工作树在合并前是干净的；最终整合分支可合入 main。

---

## Task 0: R-030 main 工作树治理

**Files:** 无（由 main 所有者完成）

- [ ] **Step 0.1: 确认 main 干净**

Run:
```bash
git -C /home/emo/orca/workspaces/test-gen/main status --short
```
Expected: 无已跟踪改动（`.playwright-mcp/` 等未跟踪 scratch 可忽略）。

- [ ] **Step 0.2: 处理 main 的 console workbench 改动**

由 main 所有者提交到 main，或另存到独立分支。**不要在整合分支里承载这些未提交改动。**

- [ ] **Step 0.3: 记录 main 干净提交**

Run:
```bash
git -C /home/emo/orca/workspaces/test-gen/main rev-parse HEAD
```
Expected: 记录 `MAIN_BASE`，后续整合分支从它开始。

---

## Task 1: 创建整合分支与 canonical 映射

**Files:**
- Create: `docs/superpowers/plans/2026-12-06-atd-automation-main-a1-integration.md`（本文件，已存在）
- Ledger: `.superpowers/sdd/2026-12-06-atd-automation-batch-a1-fixups/integration-mapping.md`

**Interfaces:** 无代码；产出映射表和冲突策略，作为后续每个 hunk 的裁决依据。

- [ ] **Step 1.1: 创建整合分支**

Run:
```bash
git -C /home/emo/orca/workspaces/test-gen/main checkout -b feat/atd-automation-integration "$MAIN_BASE"
```

- [ ] **Step 1.2: 写映射表**

在可写的 scratch 位置（不要放 main worktree）记录：

| main | A.1 canonical | 处理 |
|---|---|---|
| `automation_baseline.ts`（seal+verify，`automation_baseline_ir`） | `automation_baseline.ts` + `verifyLifecycle` | 取 A.1；保留 `verify-automation-baseline` 作为 A.1 manifest 的兼容 wrapper（如 main CLI 仍需要） |
| `automation_publish.ts`（publish+gate，`publish_record_ir`） | `automation_publish.ts` + `automation_publish_gate.ts` | 取 A.1；不再写 `publish_record_ir` |
| `automation_change_gates.ts`（plural，E-C-G1–G4） | `automation_change_gate.ts`（singular，E-C-G1–G5+freshness） | 取 A.1；删除 plural 文件并更新 imports |
| `publish-record-ir.schema.json` | `publish-record.schema.json` | A.1 schema 为准；旧 type 只读兼容 |
| `automation-baseline-ir.schema.json` | `automation-baseline-manifest.schema.json` | A.1 schema 为准；旧 type 只读兼容 |
| `conformance/automation_invariants.ts` | A.1 `run_conformance.ts` 自动化分支 | 合并为一条路径；可保留 main 的额外检查并适配 A.1 字段 |
| `environment_profile.ts` / `case_set_manifest.ts` / `keyword_registry.ts` | 无 | 保留 main |
| console workbench/product/run-gates | 无 | 保留 main；artifact 读取只依赖类型/字段，需验证 A.1 产物 |
| `cli.ts` / `validate.ts` / `lifecycle.ts` / DAG / packaging docs | 两边都有 | 逐 hunk 合并，保留两套非冲突命令与检查 |

- [ ] **Step 1.3: 固化冲突裁决规则**

- 自动化信任模块/schema/命令/测试：A.1 优先。
- main 独有能力：main 优先。
- 共享文件：手工合并，编译通过、命令无重名、import 无悬空。
- 旧 artifact_type：不新增写入；必要时加只读兼容或迁移。
- 每解决一个冲突，立即 `grep` 退役模块名与旧 artifact_type，清理引用。

---

## Task 2: 合并 A.1 到整合分支

**Files:** 全部冲突文件

- [ ] **Step 2.1: 合并 A.1**

Run:
```bash
cd /home/emo/orca/workspaces/test-gen/main
git merge --no-edit fix/hitl-low-risk
```

Expected: 冲突列表；记录到 ledger。不要 commit，不要 abort。

- [ ] **Step 2.2: 按映射表逐块解决**

必须处理至少这些冲突：
- `tools/atd/automation_baseline.ts`、`automation_publish.ts`、`automation_change_gates.ts`、`cli.ts`、`validate.ts`、`execution_pytest.ts`、`lifecycle.ts`
- `tools/atd/tests/test_automation_baseline.test.ts`、`test_automation_publish.test.ts`、`test_automation_conformance.test.ts`
- `conformance/run_conformance.ts`、`conformance/automation_invariants.ts`
- `orchestration/dag/automation.yaml`、`automation-change.yaml`
- `packaging/dsh/lib/tools.js`、`workflows/*.js`、`README`、`OPEN-QUESTIONS.md`
- `runtime/capabilities/dsh.json`、`runtime/contracts/model-output-contract.md`
- `README.md`、`evaluation/README.md`、`evaluation/dsh-live-verification.md`

裁决后运行：
```bash
grep -rn "automation_change_gates\|publish_record_ir\|automation_baseline_ir" tools/atd conformance packaging runtime | head -50
```
Expected: 只剩只读兼容或没有引用；不得有新写入路径。

- [ ] **Step 2.3: 编译检查**

Run:
```bash
npm run typecheck
```
Expected: 通过；未通过先修 import/签名，不继续。

---

## Task 3: 收敛自动化模块、schema 与 CLI

**Files:**
- `tools/atd/cli.ts`
- `tools/atd/validate.ts`
- `tools/atd/lifecycle.ts`
- `tools/atd/automation_*.ts`
- `schemas/*.json`
- `tools/atd/tests/test_cli_automation.test.ts` / `test_dsh_tool_count.test.ts`

**Interfaces:**
- 保留 A.1 命令：`set-automation-profile`、`set-assurance-scope`、`approve-automation-artifacts`、`check-automation-gate`（E-G5/E-C-G1–G5）、`seal-automation-baseline`、`publish-automation-code --allow-contract`。
- 保留 main 命令：`verify-automation-baseline`（作为 A.1 manifest 兼容 wrapper）、`import-environment-profile`、`create-case-set-manifest`、`validate-case-set-manifest`、`scaffold-keyword`、`verify-keyword`。
- schema 注册：A.1 的 `publish_record`、`automation-baseline-manifest`；main 的 `environment_profile_ir`、`case_set_manifest`；旧 `publish_record_ir`/`automation_baseline_ir` 不注册为可写类型，必要时只读解析。

- [ ] **Step 3.1: 写失败测试**

```ts
test('automation CLI has one implementation and both feature sets', () => {
  // runCli(['--help']) or inspect COMMANDS: assert A.1 + main non-overlap commands present, no duplicates
});
test('validate.ts registers A.1 and main schemas, not legacy ir types as writable', () => {});
test('no imports reference automation_change_gates.ts (plural)', () => {});
```

- [ ] **Step 3.2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_cli_automation.test.ts tools/atd/tests/test_dsh_tool_count.test.ts`
Expected: FAIL（重复/缺失/import 悬空）。

- [ ] **Step 3.3: 实现**

- 删除 plural `automation_change_gates.ts`，更新所有 import 到 singular。
- `automation_publish.ts` 只保留 publish code；gate 用 `automation_publish_gate.ts`；旧 `publish_record_ir` 写入删除。
- `automation_baseline.ts` 取 A.1；如需 `verifyAutomationBaseline`，实现为读取 A.1 manifest 并调用 `verifyLifecycle` 的兼容 wrapper。
- CLI 命令表去重；`validate.ts` schema 注册按上表。
- DSH 工具表/计数更新；`test_dsh_tool_count` 同步文档。

- [ ] **Step 3.4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_cli_automation.test.ts tools/atd/tests/test_dsh_tool_count.test.ts`
Expected: PASS。

- [ ] **Step 3.5: Commit**

```bash
git add tools/atd schemas tools/atd/tests
git commit -m "merge(atd): converge automation modules, schemas, and CLI"
```

---

## Task 4: 保留 main 非重叠能力

**Files:** main 独有模块与测试
- `tools/atd/environment_profile.ts`、`case_set_manifest.ts`、`keyword_registry.ts`
- `tools/atd/tests/test_environment_profile.test.ts`、`test_case_set_manifest.test.ts`、`test_keyword_registry.test.ts`
- console workbench/product/run-gates 文件

- [ ] **Step 1: 运行 main 独有测试**

Run:
```bash
node --import tsx --test tools/atd/tests/test_environment_profile.test.ts tools/atd/tests/test_case_set_manifest.test.ts tools/atd/tests/test_keyword_registry.test.ts
```
Expected: PASS；若因 A.1 merge 改了共享 helper，修 import/签名，不改行为。

- [ ] **Step 2: 保留 console 测试**

Run:
```bash
npm --prefix console test
npm --prefix console/web test
```
Expected: PASS；若 artifact 类型/字段不匹配，补兼容渲染或回退原始 JSON。

---

## Task 5: 合并 conformance

**Files:**
- `conformance/run_conformance.ts`
- `conformance/automation_invariants.ts`
- `conformance/expected/invariants.json`

**Interfaces:**
- `run_conformance` 只保留一条自动化不变量路径；可调用 main 的 `runAutomationInvariants`，但必须使用 A.1 的 artifact 名/字段（`automation-baseline-manifest.json`、`publish_record`、coverage `assurance_open`/`synthetic_obligations`）。
- 不重复报告同一问题；不引入与 A.1 矛盾的断言。

- [ ] **Step 1: 写失败测试**

```ts
test('conformance runs A.1 automation invariants and main extras without duplicates', () => {
  // run conformance on AUTO-001; assert problems [] and no duplicate messages
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx conformance/run_conformance.ts --run-dir evaluation/golden-dataset/automation/reference/AUTO-001`
Expected: 若重复/字段不匹配则 fail。

- [ ] **Step 3: 实现**

- 以 A.1 的自动化分支为主，移植 main `automation_invariants` 中 A.1 没有的检查；字段映射到 A.1。
- 删除重复检查；保留 true extra checks。
- 更新 `conformance/expected/invariants.json`（如需要）。

- [ ] **Step 4: 运行验证**

Run: `node --import tsx conformance/run_conformance.ts --run-dir evaluation/golden-dataset/automation/reference/AUTO-001`
Expected: exit 0，`problems: []`。

- [ ] **Step 5: Commit**

```bash
git add conformance
git commit -m "merge(atd): unify automation conformance invariants"
```

---

## Task 6: Console/产物兼容

**Files:** `console/src`、`console/web/src`（main 侧，尽量不改 A.1）

- [ ] **Step 1: 检查 artifact 依赖**

Run:
```bash
grep -rn -E "automation_baseline_ir|publish_record_ir|automation_coverage|assurance_open|synthetic_obligations" console/src console/web/src | head -50
```
Expected: 明确哪些视图依赖旧类型/字段。

- [ ] **Step 2: 补兼容**

- 旧 `automation_baseline_ir`/`publish_record_ir` 只读渲染或回退 JSON；A.1 新类型正常展示。
- `automation_coverage` 视图接受 A.1 新字段（`assurance_open`、`synthetic_obligations` 可选）。
- 不删除 main 的 workbench/product 视图。

- [ ] **Step 3: 运行 console 测试与构建**

Run:
```bash
npm --prefix console test
npm --prefix console/web test
npm --prefix console/web run build
```
Expected: PASS。

- [ ] **Step 4: Commit**

```bash
git add console
git commit -m "merge(console): support canonical automation artifacts"
```

---

## Task 7: 文档、工具计数与 ROADMAP

**Files:** README、`packaging/dsh/README.md`、`docs/automation-commands.md`、`runtime/capabilities/dsh.json`、`ROADMAP.md`

- [ ] **Step 1: 更新工具计数与命令参考**

Run:
```bash
node --import tsx tools/atd/cli.ts selftest  # 或现有 tool count 来源
```
Expected: 记录合并后的工具数；更新所有引用该数字的文档。

- [ ] **Step 2: 运行文档测试**

Run:
```bash
node --import tsx --test tools/atd/tests/test_dsh_tool_count.test.ts tools/atd/tests/test_automation_docs.test.ts
```
Expected: PASS。

- [ ] **Step 3: 更新 ROADMAP A.2 状态**

A.2 完成后把 R-026–R-031 标为已完成；记录最终合并提交。

---

## Task 8: 全链路复验与最终评审

- [ ] **Step 1: 全量测试**

Run:
```bash
npm run typecheck
npm run test:atd
npm --prefix console test
npm --prefix console/web test
npm --prefix console/web run build
```
Expected: 全部 PASS；若 assurance pytest 分支仍跳过，显式记录。

- [ ] **Step 2: 真实 E2E 与评估**

Run:
```bash
node --import tsx --test tools/atd/tests/test_automation_real_e2e.test.ts
node --import tsx evaluation/run_golden_eval.ts --runs-root evaluation/golden-dataset/automation/reference --sample AUTO-001
node --import tsx conformance/run_conformance.ts --run-dir evaluation/golden-dataset/automation/reference/AUTO-001
```
Expected: E2E PASS；golden pass；conformance exit 0。

- [ ] **Step 3: 最终评审**

用独立 reviewer 对整合分支与 main 的 diff 做整分支评审；重点验证：
- 只有一套自动化实现；
- main 非重叠能力保留；
- A.1 信任链未削弱；
- console/工具计数/文档一致。

- [ ] **Step 4: 合入 main**

评审 clean 后，从干净的 main worktree 合并整合分支；合并后重跑全量；再删除整合分支。

## 验收标准

1. `automation_change_gates.ts`（plural）、旧 `automation_baseline_ir`/`publish_record_ir` 写入路径不再存在；自动化模块/命令/schema 各只有一套。
2. main 的 environment-profile、case-set-manifest、keyword-registry、console workbench/product 测试通过。
3. A.1 的 E2E、conformance、golden 在整合分支通过。
4. 全量 `npm run test:atd`、console 测试、web 测试、typecheck、build 通过。
5. 最终独立评审 Ready to merge? Yes；合入 main 后 main worktree 干净。
