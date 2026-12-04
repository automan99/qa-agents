# ATD M1 首次设计流水线实施计划

> **致代理执行者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans，按任务逐项实施本计划。使用复选框（`- [ ]`）跟踪进度。

**目标：** 在统一核心上完成首次设计流水线 A2–A9，并生成可用的 Claude Code 命令执行手册，同时保持 DSH 适配器契约一致。

**架构：** 增加缺失的产物 schema、代理 profile/prompt、技能、规则、调度器、模块分组、合并、G2/G3 门禁以及 DSH 工作流候选生成。确定性工具平面仍是唯一负责状态记录的一方。

**技术栈：** Python 3.11+（标准库、`jsonschema`、`PyYAML`）、Markdown/JSON/YAML 资产、unittest。

**规格：** `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`

## 全局约束

- 工具和代理不得访问网络。
- 核心资产不得引用宿主 API。
- 只有工具平面分配 ID、构建可追溯性、计算覆盖率并决定门禁。
- 代理只写 `draft` 产物。
- 除非人类伙伴要求，否则不做 git 提交。
- 在插件契约验证之前，DSH 能力条目保持 `unverified`。

## 评审重点

- 即使 JSON 通过 schema，没有方法理由的策略也必须让 G2 失败。
- 没有测试点的 P0 需求，以及没有边界测试点的数值边界，必须让 G3 失败。
- 模块并行分发计划不得悄悄丢掉模块，也不得超过配置的并行度。
- 跨模块文件出现重复用例 ID 时必须报告，而不是合并掉。
- 生成的 DSH 工作流必须标注原生/候选状态，且绝不能声称可安装。

---

### 任务 1：M1 产物 schema

**文件：**
- 新建：`schemas/strategy-ir.schema.json`、`schemas/test-model-ir.schema.json`、`schemas/risk-ir.schema.json`、`schemas/experience-context.schema.json`
- 修改：`tools/atd/validate.py`（产物 schema 映射）
- 测试：`tools/atd/tests/test_m1_schemas.py`

**接口：**
- 产生 schema 名称：`strategy_ir`、`test_model_ir`、`risk_ir`、`experience_context`。

- [ ] **步骤 1：编写失败测试**，为全部四个产物提供有效示例。
- [ ] **步骤 2：运行测试** → 失败（缺少 schema）。
- [ ] **步骤 3：创建 schema 并更新映射。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 2：调度器、模块分组与合并

**文件：**
- 新建：`tools/atd/scheduler.py`、`tools/atd/modules.py`、`tools/atd/merge.py`
- 修改：`tools/atd/cli.py`（增加 `plan`、`group-modules`、`merge-cases`）
- 测试：`tools/atd/tests/test_scheduler.py`、`tools/atd/tests/test_modules.py`、`tools/atd/tests/test_merge.py`

**接口：**
- `load_dag(path: Path) -> dict`
- `ready_nodes(dag: dict, completed: set[str]) -> list[dict]`
- `build_plan(dag: dict, completed: set[str], max_parallel: int = 4) -> dict`，包含 `ready`、`parallel_groups`、`blocked_by`。
- `group_test_points(test_points: list[dict]) -> dict[str, list[str]]`
- `merge_case_irs(artifacts: list[dict]) -> tuple[dict, list[str]]`

- [ ] **步骤 1：编写失败测试**，覆盖依赖就绪、并行分发边界、模块分组和重复用例 ID。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现模块和 CLI 命令。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 3：G2 与 G3 门禁

**文件：**
- 修改：`tools/atd/gate.py`
- 测试：`tools/atd/tests/test_gate_m1.py`

**接口：**
- 当策略缺少范围/目标/方法理由时，`check_gate("G2", artifacts)` 阻塞。
- 当 P0 需求没有测试点、数值边界没有 boundary 类测试点、或角色没有 permission 类测试点时，`check_gate("G3", artifacts)` 阻塞。

- [ ] **步骤 1：编写失败测试**，覆盖三类 G2/G3 阻塞。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现 `_check_g2` 和 `_check_g3`；扩展 CLI 选项。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 4：代理 profile、prompt、技能与规则

**文件：**
- 新建 profile：`runtime/profiles/{experience-retriever,test-strategist,test-modeler,test-point-designer,module-case-designer,risk-explorer,independent-reviewer,document-assembler}.agent.yaml`
- 新建 prompt：`runtime/prompts/<相同 id>.md`
- 新建技能：`skills/{test-strategy,experience-retrieval,test-case-standard,coverage-analysis,review-rubric}/SKILL.md`
- 新建方法：`methods/functional/{boundary-value,equivalence-partitioning,decision-table,state-transition,scenario,exception}/METHOD.md`
- 新建规则：`rules/global/QA-CASE-001.yaml`、`rules/global/QA-COV-001.yaml`
- 修改：`skills/registry.yaml`
- 测试：`tools/atd/tests/test_m1_assets.py`

**接口：**
- 每个 profile 遵循 M0 profile 形状，并指向存在的 prompt。
- 注册表把新技能标记为 `active`。
- 构建渲染九个代理 Markdown 文件。

- [ ] **步骤 1：编写失败测试**，覆盖 profile/prompt/技能/规则的存在性和构建出的代理数量。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：创建资产并更新注册表。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 5：完整的 Claude Code 命令执行手册与 DSH 工作流候选

**文件：**
- 修改：`packaging/claude-code/commands/design.md`
- 新建：`tools/atd/workflow_gen.py`
- 在 `tools/atd/tests/test_workflow_gen.py` 中创建测试覆盖
- 修改：`build.py`（生成 `dist/dsh/workflows/first-design.candidate.yaml`）

**接口：**
- `generate_dsh_workflow(dag: dict) -> dict`，节点类型为 `task|parallel|condition|loop|merge|human_approval`，并设置 `status: candidate_unverified`。
- Claude Code 命令运行 A1–A9、G1–G5 以及两轮修复循环。

- [ ] **步骤 1：编写失败测试**，覆盖工作流类型/状态以及命令包含全部阶段。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现生成器，更新构建和命令执行手册。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 6：完整工具平面一致性

**文件：**
- 测试：`tools/atd/tests/test_full_pipeline.py`

**接口：**
- 一组合成的完整产物通过校验，构建出需求全覆盖的可追溯性，通过 G1–G5，并渲染所有必需章节。

- [ ] **步骤 1：编写失败测试**，使用合成的完整运行。
- [ ] **步骤 2：运行测试** → 因缺少行为而失败。
- [ ] **步骤 3：修复工具平面或门禁逻辑。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 7：文档与版本锁定

**文件：**
- 修改：`README.md`、`versions.lock`
- 修改：`runtime/adapters/dsh/README.md`

- [ ] **步骤 1：更新状态、命令和版本矩阵。**
- [ ] **步骤 2：运行完整测试套件并构建。**
- [ ] **步骤 3：报告结果和延期项。**
