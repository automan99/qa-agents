# ATD M6 后续计划

> 在当前会话中执行。采用测试先行；完整测试套件、黄金语料、参考评估、录制模型契约以及两个构建均已重新运行。

**目标：** 补齐评审中列出的剩余缺口：深度 OpenAPI IR、黄金期望/参考评估、生命周期并发与迁移，以及剩余的安全/批准缺口。

## 全局约束

- 工具平面不得访问网络。
- 只有工具平面可以封存哈希、迁移状态和执行门禁。
- 实时 DSH/模型验证仍有意跳过。

---

### 任务 1：深度 OpenAPI Interface IR

**文件：** `tools/atd/documents.py`、`schemas/interface-ir.schema.json`
**测试：** `tools/atd/tests/test_documents.py`

- [x] 跨 components 解析本地 JSON-pointer `$ref`。
- [x] 导出 `components.schemas`，包含嵌套引用和循环标记。
- [x] 捕获 operationId/summary/tags/deprecated/security。
- [x] 解析 path/operation 参数、请求体，以及带 schema 的响应详情。
- [x] 显式标记无法解析的外部引用。
- [x] 对 interface、schema、info 和 servers 递归应用脱敏。

---

### 任务 2：黄金期望与参考评估

**文件：** `evaluation/golden-dataset/corpus.yaml`、
`evaluation/golden-dataset/reference/ORD-001/`、
`evaluation/run_golden.py`、`evaluation/run_golden_eval.py`
**测试：** `tools/atd/tests/test_e2e_golden.py`

- [x] 为全部 20 个样本添加必需术语/数字/验收标准期望，以及变更章节/删除期望。
- [x] 在确定性语料运行器中强制执行期望。
- [x] 添加通过 G1–G5 和阈值的 ORD-001 参考运行。
- [x] 添加针对参考运行或模型产出的运行目录评估器。

---

### 任务 3：生命周期并发与迁移

**文件：** `tools/atd/locking.py`、`tools/atd/lifecycle.py`、
`tools/atd/migrate.py`、`tools/atd/cli.py`
**测试：** `tools/atd/tests/test_locking.py`、`test_migrate.py`

- [x] 每次运行使用带超时的排他建议锁（advisory lock）（advisory lock）。
- [x] 事务日志以及用于中断更新的 `recover-lifecycle`。
- [x] `migrate-run` dry-run/apply：封存旧式非草稿产物并补充缺失台账条目；拒绝与台账不匹配的被篡改产物。
- [x] 并发迁移测试记录两条台账条目。

---

### 任务 4：剩余批准/安全缺口

**文件：** `tools/atd/lifecycle.py`、`tools/atd/documents.py`、
`tools/atd/redaction.py`、`tools/atd/cli.py`、
`packaging/dsh/lib/capabilities.js`、`packaging/dsh/index.js`
**测试：** `test_lifecycle.py`、`test_documents.py`、`test_security.py`、
`test_dsh_bundle.py`

- [x] 除评审门禁外，批准还需要通过的评审报告（首次设计）或回归报告（变更）。
- [x] 拒绝旧式 `.doc`/`.xls` 并提示转换（CLI 清晰报告）。
- [x] 自定义脱敏模式（`--redaction-patterns` /
      `ATD_REDACTION_PATTERNS`）和 `--block-on-redactions`。
- [x] 当缺少必需的 `tools`/`skills` 能力时，DSH 插件包采用默认拒绝（fail closed）策略。

## 剩余项（外部 / 有意未验证）

- [x] 已验证 DSH `0.2.2-rc.5` profile 组合 + 真实 `apply()`
      （30 个工具、59 个技能、2 个 hook）—— 参见
      `evaluation/dsh-live-verification.md`。
- [x] 录制了一次实时 Claude CLI JSON 冒烟响应并通过 schema 校验
      （`evaluation/model-fixtures/live/`）。
- [ ] 由模型驱动的 DSH 工作流运行；pre-tool-use 拒绝行为。
- [ ] 纯图片 PDF 的 OCR。
- [x] 通过 `ATD_PDF_PASSWORD` 处理加密 PDF（可选 `pypdf`/`pdftotext`）。
- [x] `.xls` 使用可选 `xlrd`，`.doc` 使用可选 `antiword`。
- [x] DOCX 页眉/页脚/脚注；XLSX 日期和公式索引。
- [x] 变更样本参考运行（ORD-002）和变更评估。

## 本会话中的后续工作

- [x] 按产物定向的评审报告（per-artifact review-report targeting）。
- [x] HMAC 签名的生命周期台账（`ATD_LEDGER_KEY`）。
- [x] 严格安全模式（`ATD_SECURITY_STRICT`）在没有允许列表时默认拒绝（fail closed）。
- [x] 可选 `pypdf`/`pdftotext` PDF 引擎。
