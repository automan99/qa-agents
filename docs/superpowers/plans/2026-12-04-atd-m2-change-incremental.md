# ATD M2 变更与增量生成计划

> **致代理执行者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans，按任务逐项实施本计划。使用复选框（`- [ ]`）跟踪进度。

**目标：** 增加 ATD 的第二条工作流：接收变更后的文档、识别语义变更、沿可追溯性图分析影响、生成增量变更集，并对结果设置门禁，同时不重新生成未受影响的用例。

**架构：** 确定性工具负责文本/文档差异、影响传播、变更集和基线。LLM 代理负责语义分类、影响推理、范围内的增量设计和回归评审。核心 DAG 和产物保持与宿主无关；Claude Code 命令执行手册和 DSH 候选工作流使用同一套定义。

**技术栈：** Python 3.11+（标准库、`jsonschema`、`PyYAML`）、Markdown/JSON/YAML 资产、unittest。

**规格：** `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`

## 全局约束

- 工具和代理不得访问网络。
- 核心资产不得引用宿主 API。
- 只有工具平面计算 ID、差异、影响边、覆盖率、门禁和基线。
- 代理写 `draft` 产物；已发布基线不可变。
- 未受影响的已批准用例除版本/血缘元数据外必须逐字节一致。
- 除非人类伙伴要求，否则不做 git 提交。
- DSH 能力条目保持 `unverified`；变更工作流同样是候选。

## 评审重点

- 纯格式变化或同义改写不得触发用例重新生成。
- 数值规则变化必须传播到边界测试点和用例，但不得重写无关模块。
- 删除需求必须把依赖资产标记为过时/需评审，而不是悄悄丢掉。
- 文档冲突必须在确认前阻塞变更集。
- 影响传播必须遵守模块边界、关系类型和置信度边界。
- 基线不可变：已发布产物不能被变更运行覆盖。

---

### 任务 1：变更产物 schema

**文件：**
- 新建：`schemas/document-diff-ir.schema.json`、`schemas/change-ir.schema.json`、`schemas/impact-ir.schema.json`、`schemas/change-set.schema.json`、`schemas/regression-report.schema.json`
- 修改：`tools/atd/validate.py`
- 测试：`tools/atd/tests/test_m2_schemas.py`

- [ ] **步骤 1：编写带有效示例的失败测试。**
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：添加 schema 和映射条目。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 2：确定性文档差异

**文件：**
- 新建：`tools/atd/doc_diff.py`
- 测试：`tools/atd/tests/test_doc_diff.py`

**接口：**
- `diff_documents(old_text: str, new_text: str) -> dict`，输出章节/段落变更和哈希。
- `classify_text_change(old: str, new: str) -> str`，返回 `NO_CHANGE`、`FORMAT_ONLY` 或 `TEXT_CHANGE`。

- [ ] **步骤 1：编写失败测试**，覆盖相同文本、纯格式变化和真实文本变化。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现确定性的段落/章节 diff。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 3：变更与影响代理

**文件：**
- 新建 profile/prompt：`document-diff-agent`、`change-analyzer`、`impact-analyzer`、`incremental-designer`、`regression-reviewer`
- 新建技能：`document-diff`、`semantic-change-analysis`、`impact-analysis`、`incremental-generation`、`regression-review`
- 修改：`skills/registry.yaml`
- 测试：`tools/atd/tests/test_m2_assets.py`

- [ ] **步骤 1：编写失败测试**，覆盖 profile、prompt、技能和注册表条目。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：创建资产。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 4：影响传播工具

**文件：**
- 新建：`tools/atd/impact.py`
- 测试：`tools/atd/tests/test_impact.py`

**接口：**
- `propagate_impact(change_ir: dict, traceability: dict, assets: dict, max_depth: int = 3) -> dict`
- 输出：受影响资产及其 `impact_type`、`impact_level`、`reason` 和 `path`。

- [ ] **步骤 1：编写失败测试**，覆盖规则→测试点→用例的直接传播、模块边界停止和有界深度。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现有界图遍历。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 5：变更集与基线工具

**文件：**
- 新建：`tools/atd/change_set.py`、`tools/atd/baseline.py`
- 修改：`tools/atd/cli.py`（`change-set`、`publish-baseline`、`compare-baseline`）
- 测试：`tools/atd/tests/test_change_set.py`、`tools/atd/tests/test_baseline.py`

**接口：**
- `build_change_set(base: dict, candidate: dict, impact: dict) -> dict`，包含 `UNCHANGED/MODIFIED/ADDED/OBSOLETE/REVIEW_REQUIRED`。
- `publish_baseline(run_dir: Path, baseline_dir: Path) -> Path`，拒绝覆盖。
- `compare_baselines(old: Path, new: Path) -> dict`。

- [ ] **步骤 1：编写失败测试**，覆盖未变更保留、新增/修改/过时状态和拒绝覆盖。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现工具和 CLI。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 6：变更 DAG 与执行手册

**文件：**
- 新建：`orchestration/dag/change.yaml`
- 新建：`packaging/claude-code/commands/change.md`
- 修改：`tools/atd/workflow_gen.py`（支持任意 DAG 文件）
- 修改：`build.py`（生成 `change.candidate.yaml`）
- 测试：`tools/atd/tests/test_change_flow.py`

- [ ] **步骤 1：编写失败测试**，覆盖变更 DAG 阶段和候选工作流输出。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：创建 DAG、执行手册和构建输出。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 7：一致性与文档

**文件：**
- 新建：`conformance/fixtures/FX-001-change/` 样本
- 测试：`tools/atd/tests/test_m2_change_conformance.py`
- 修改：`README.md`、`versions.lock`、`runtime/adapters/dsh/README.md`

- [ ] **步骤 1：编写失败测试**，覆盖完整变更运行：规则变更 → 影响 → 变更集 → 基线。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现或修复，直到一致性测试通过。**
- [ ] **步骤 4：运行完整测试套件并构建全部目标。**
