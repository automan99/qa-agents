# ATD M3 评估与经验计划

> **致代理执行者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans，按任务逐项实施本计划。使用复选框（`- [ ]`）跟踪进度。

**目标：** 增加可度量的质量指标、黄金数据集评估测试台、本地经验检索和异步经验挖掘，使插件不仅可以被运行，还可以被评估和改进。

**架构：** 确定性指标和评估基于产物与可追溯性运行。经验资产保持与宿主无关；检索选择适用模式而不复制用例；挖掘必须经过显式评审才能晋升。指标和评估输出沿用与 M1/M2 相同的产物/证据约定。

**技术栈：** Python 3.11+（标准库、`jsonschema`、`PyYAML`）、Markdown/JSON/YAML 资产、unittest。

**规格：** `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`

## 全局约束

- 工具和代理不得访问网络。
- 指标基于产物 ID 和工具平面的可追溯性计算，而不是文字相似度。
- 历史经验只能是 `pattern_only` / `heuristic_only` / `reference_only`；绝不能是复制来的用例。
- 经验挖掘器的输出是候选资产，不是已发布经验。
- 除非人类伙伴要求，否则不做 git 提交。
- DSH 能力保持 `unverified`。

## 评审重点

- 存在重复用例 ID 的运行必须报告非零重复率。
- 即使门禁通过，待定假设也必须拉低“有依据假设”指标。
- 经验检索必须拒绝不相关资产，且绝不复制历史用例。
- 评估阈值必须让缺少必需产物或覆盖目标的夹具失败。
- 挖掘出的经验不得自动发布。

---

### 任务 1：设计与变更指标

**文件：**
- 新建：`tools/atd/metrics.py`
- 测试：`tools/atd/tests/test_metrics.py`

**接口：**
- `compute_design_metrics(artifacts: dict, traceability: dict) -> dict`，包含需求/测试点/业务规则/验收标准覆盖率、重复率、无依据假设率、可追溯性完整度。
- `compute_change_metrics(change_set: dict, impact: dict) -> dict`，包含动作计数和影响级别计数。

- [ ] **步骤 1：编写失败测试**，覆盖覆盖率、重复率、待定假设和动作计数。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现指标函数。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 2：经验加载与选择

**文件：**
- 新建：`tools/atd/experience.py`
- 新建示例资产：`experience/defect-patterns/amount-boundary.yaml`、`experience/test-patterns/source-traceability.yaml`
- 测试：`tools/atd/tests/test_experience.py`

**接口：**
- `load_experience(root: Path) -> list[dict]`
- `select_experience(requirements: list[dict], experiences: list[dict]) -> list[dict]`，按适用性匹配且不复制用例。

- [ ] **步骤 1：编写失败测试**，覆盖加载、相关性过滤和复用策略。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现加载与选择。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 3：经验挖掘器代理与技能

**文件：**
- 新建：`runtime/profiles/experience-miner.agent.yaml`
- 新建：`runtime/prompts/experience-miner.md`
- 新建：`skills/experience-mining/SKILL.md`
- 修改：`skills/registry.yaml`
- 测试：`tools/atd/tests/test_m3_assets.py`

- [ ] **步骤 1：编写失败测试**，覆盖 profile/prompt/技能和构建出的代理数量。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：创建资产；输出为候选经验资产，绝不自动发布。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 4：黄金数据集与评估测试台

**文件：**
- 新建：`evaluation/golden-dataset/manifest.yaml`
- 新建：`evaluation/golden-dataset/FX-001/` 元数据
- 新建：`evaluation/run_eval.py`
- 修改：`tools/atd/cli.py`（`eval`）
- 测试：`tools/atd/tests/test_eval.py`

**接口：**
- `evaluate_run(run_dir: Path, thresholds: dict) -> dict`，对每项指标给出通过/失败和阻塞项。
- CLI `eval --run-dir --thresholds`。
- 黄金 manifest 列出夹具和预期不变量。

- [ ] **步骤 1：编写失败测试**，覆盖通过/失败阈值和缺失产物。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现评估测试台和 manifest。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 5：审计与运行时指标

**文件：**
- 新建：`tools/atd/audit.py`
- 测试：`tools/atd/tests/test_audit.py`

**接口：**
- `append_event(run_dir: Path, event: dict) -> None`，写出标准 JSONL。
- `read_events(run_dir: Path) -> list[dict]`。

- [ ] **步骤 1：编写失败测试**，覆盖追加/读取和畸形行处理。
- [ ] **步骤 2：运行测试** → 失败。
- [ ] **步骤 3：实现。**
- [ ] **步骤 4：运行测试** → 通过。

---

### 任务 6：一致性、文档和版本锁定

**文件：**
- 新建：`tools/atd/tests/test_m3_conformance.py`
- 修改：`README.md`、`versions.lock`、`runtime/adapters/dsh/README.md`

- [ ] **步骤 1：编写一致性测试**，计算指标并评估一次运行。
- [ ] **步骤 2：运行测试** → 修复直到通过。
- [ ] **步骤 3：更新文档和版本。**
- [ ] **步骤 4：运行完整测试套件并构建全部目标。**
