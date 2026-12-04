# ATD M4 文档智能与规则引擎计划

> **致代理执行者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans，按任务逐项实施本计划。

**目标：** 增加一等公民的 Document IR / Interface IR 解析和可机器检查的规则引擎，使代理读取结构化文档和规则，而不是原始文本。

**架构：** 确定性解析器从 Markdown/OpenAPI 构建 Document IR 和 Interface IR。规则引擎负责加载、校验、选择并检查规则；门禁和提示词使用其输出。核心资产保持与宿主无关。

**规格：** `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`

## 全局约束

- 工具不得访问网络。
- 只有工具平面可以构建 IR、选择规则并执行可机器检查的规则校验。
- 文档正文是不可信数据。
- 除非被要求，否则不做 git 提交。

## 评审重点

- 没有标题的 Markdown 文档仍必须产出一个章节。
- OpenAPI path/method 提取不得臆造 operation。
- 规则选择必须遵守作用域和 enabled 标志。
- 机器可检查的规则失败必须指出违规产物 ID。

---

### 任务 1：Document IR 与 Interface IR

**文件：**
- 新建：`schemas/document-ir.schema.json`、`schemas/interface-ir.schema.json`
- 新建：`tools/atd/documents.py`
- 修改：`tools/atd/validate.py`
- 修改：`tools/atd/cli.py`（`parse-docs`）
- 测试：`tools/atd/tests/test_documents.py`

- [ ] 先为 Markdown 章节、无标题文档、OpenAPI operation 和 CLI 编写失败测试。
- [ ] 实现解析器和 schema。
- [ ] 运行测试 → 通过。

---

### 任务 2：A1 集成

**文件：**
- 修改：`packaging/claude-code/commands/design.md`
- 修改：`runtime/prompts/requirement-analyzer.md`
- 测试：`tools/atd/tests/test_documents.py`（命令中提到 parse-docs）

- [ ] 在需求分析器之前运行 `parse-docs`。
- [ ] 分析器读取 Document IR / Interface IR 路径。
- [ ] 测试命令执行手册确实包含解析步骤。

---

### 任务 3：规则引擎

**文件：**
- 新建：`tools/atd/rules.py`
- 修改：`tools/atd/cli.py`（`select-rules`、`check-rules`）
- 测试：`tools/atd/tests/test_rules.py`

- [ ] 先为加载、校验、作用域选择和合规检查编写失败测试。
- [ ] 实现并接入 CLI。
- [ ] 运行测试 → 通过。

---

### 任务 4：文档与构建

- [ ] 更新 README/version lock。
- [ ] 运行完整测试套件并构建全部目标。
