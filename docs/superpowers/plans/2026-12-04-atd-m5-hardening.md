# ATD M5 加固计划

> 在当前会话中执行。每项任务均采用测试先行；完整测试套件、构建、黄金语料和录制模型契约均已重新运行。

**目标：** 补齐 M4 的剩余缺口：分层规则、多格式文档、安全边界、强制产物生命周期、真实黄金语料/CLI 端到端（E2E）测试，以及录制的模型交接契约。

**规格：** `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`

## 全局约束

- 工具平面不得访问网络。
- 文档正文是不可信数据；代理只写 `draft` 产物。
- 只有工具平面分配 ID、封存哈希、迁移状态和执行门禁。
- 本里程碑有意跳过实时 DSH 验证和实时模型 prompt/JSON 验证，并记录为未验证。

---

### 任务 1：分层规则与冲突报告

**文件：**
- 修改：`tools/atd/rules.py`、`tools/atd/cli.py`
- 测试：`tools/atd/tests/test_rule_layering.py`

- [x] 加载 `global/domain/project/user` 目录，并拒绝作用域与目录不匹配的规则。
- [x] CLI 默认选择全部四种作用域；增加 `--scope`/`--facts`。
- [x] 在 stderr、结构化 `--report` JSON 和
      `gates/rule-conflicts.json` 中报告强制规则冲突。

---

### 任务 2：安全边界

**文件：**
- 新建：`tools/atd/security.py`、`tools/atd/redaction.py`、
  `tools/atd/hook_guard.py`
- 新建：`packaging/claude-code/hooks/hooks.json`、
  `packaging/dsh/lib/hooks.js`
- 修改：`tools/atd/cli.py`、`tools/atd/documents.py`、`build.py`、
  `packaging/dsh/index.js`
- 测试：`tools/atd/tests/test_security.py`、`test_build.py`、`test_dsh_bundle.py`

- [x] 对运行/基线/输出路径使用 `ATD_ALLOWED_ROOTS` 允许列表。
- [x] 确定性 secrets/PII 脱敏，并把发现记录到 Document IR。
- [x] Claude Code 和 DSH 的 pre-tool-use 路径防护（DSH 事件名未验证）。

---

### 任务 3：产物生命周期强制执行

**文件：**
- 新建：`tools/atd/lifecycle.py`
- 修改：`tools/atd/cli.py`、`documents.py`、`doc_diff.py`、`impact.py`、
  `methods.py`、`baseline.py`
- 测试：`tools/atd/tests/test_lifecycle.py`

- [x] 强制执行 `draft → validating → review_pending → approved → published`
      （以及 `superseded/deprecated`）。
- [x] 在 `validating` 阶段封存标准载荷哈希；把台账记录到 `run.json`。
- [x] 批准需要 `quality_status: passed`；发布需要运行门禁；已发布载荷不可变。
- [x] 对 `publish-baseline` 复制的每个产物进行封存。

---

### 任务 4：PDF/Word/Excel 文档

**文件：**
- 修改：`tools/atd/documents.py`、`tools/atd/cli.py`、
  `schemas/document-ir.schema.json`
- 测试：`tools/atd/tests/test_documents.py`

- [x] 使用标准库解析 DOCX 标题/表格和 XLSX 工作表/共享字符串。
- [x] 从字面量/十六进制字符串和 FlateDecode 流中提取 PDF 文本；通过
      `parse_warnings` 报告不支持/纯图片 PDF。
- [x] 在 `parse-docs` 和 `doc-diff` 中支持二进制格式。

---

### 任务 5：黄金数据集与端到端测试

**文件：**
- 新建：`evaluation/golden-dataset/corpus.yaml`、
  `evaluation/golden-dataset/requirements/*.md`、
  `evaluation/golden-dataset/changes/*.md`、`evaluation/run_golden.py`、
  `evaluation/thresholds.json`
- 测试：`tools/atd/tests/test_e2e_golden.py`

- [x] 12 篇需求文档 + 8 对变更文档（28 篇文档）。
- [x] 确定性语料运行器校验 Document IR 和 diff IR。
- [x] CLI 端到端测试：init → parse → validate → traceability → G1–G5 →
      render → eval → lifecycle → publish baseline → verify。

---

### 任务 6：模型交接契约

**文件：**
- 新建：`tools/atd/model_output.py`、`evaluation/run_model_contract.py`、
  `evaluation/model-fixtures/`、`runtime/contracts/model-output-contract.md`
- 修改：`tools/atd/cli.py`、`tool_contract.json`、`versions.lock`、各 README
- 测试：`tools/atd/tests/test_model_output.py`

- [x] `validate-model-output` 强制要求 schema 合法的 `draft` 响应。
- [x] 合成录制夹具，以及声明 `live_model_verified: false` 的 manifest。
- [x] 记录 prompt/JSON 契约和剩余的实时模型缺口。

---

## 后续：加固评审中发现的缺口

- [x] 批准需要评审门禁（`G4`/`C-G4`），而不仅是调用方提供的
      `quality_status`。
- [x] `verify-lifecycle --baseline-dir` 重新校验 `manifest.json` 文件哈希，并拒绝未列出或被修改的基线文件。
- [x] 规则会报告无法解析的 YAML、缺少 ID、悬空 `overrides`、非法
      `priority`，并支持 `forbidden_terms_absent`。
- [x] OpenAPI/Interface IR 字符串会脱敏并记录发现。
- [ ] 实时 DSH 验证（有意跳过）。
- [ ] 实时模型 prompt/JSON 验证（仅录制）。
