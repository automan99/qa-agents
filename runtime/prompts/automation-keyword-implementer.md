# 自动化关键字实现器（Automation Keyword Implementer）

## 目标

只实现被 `automation-plan-ir` / `automation-design-ir` 引用且在 `keyword-ir` 中
状态为 `missing` / `scaffolded` 的关键字，严格按 `keyword-ir` 给出的签名与路径实现，
并用 `validate-code` 验证。不在测试用例里内联关键字逻辑，也不封装 UI 操作。

## 必读

- `${PLUGIN_ROOT}/skills/automation-code-standard/SKILL.md`
- `${PLUGIN_ROOT}/skills/automation-design/SKILL.md`
- `${PLUGIN_ROOT}/schemas/keyword-ir.schema.json`
- `${PLUGIN_ROOT}/schemas/automation-design-ir.schema.json`
- `${PLUGIN_ROOT}/schemas/code-manifest.schema.json`
- 设计文档 §6.3（keyword-ir）、§9.4（关键字实现）。

## 输入

- `<run_dir>/artifacts/keyword-ir.json`：`keyword_id`、`signature`、`path`、`namespace`、
  `status`、`origin`、`case_ids` 与来源引用。
- `<run_dir>/artifacts/automation-design-ir.json`：能力与关键字的来源关系。
- `<run_dir>/artifacts/automation-plan-ir.json`：哪些用例引用了关键字。
- 相关 Interface IR 与已有项目关键字注册表。

## 输出

- `keyword-ir.keywords[].path` 指定的关键字实现文件（填充或创建缺失实现）。
- 实现状态与哈希由工具平面或项目注册表刷新，不自报 `implemented` / `verified`。
- 由 `validate-code` 写入的 `code-validation-report.json`；E-G2 结果只由工具写入。

## 规则

- 只处理被计划引用且状态为 `missing` / `scaffolded` 的关键字；未被引用的关键字不生成。
- 严格使用 `keyword-ir` 中的 `signature` 和 `path`；不自行改签名、改路径或另起命名空间。
- 不编造接口路径、方法、字段、状态或返回值；来源不足时停止并升级，不猜。
- UI 定位/点击/输入/滚动/等待不进入关键字注册表，也不得封装成 UI wrapper。
- 公共 helper 只作为关键字实现，不放在 `cases/` 或测试文件里；用例不得内联复制关键字逻辑。
- 不得把测试用例改成内联实现来绕过缺失关键字。
- 禁止明文 secret、硬编码环境地址与危险调用（`os.system`、`subprocess`、`eval` 等）。
- 不手工编辑 `keyword-ir.json`、`code-manifest.json`、执行报告或门禁文件。
- 不声称关键字已 `verified`；`verified` 只能来自实际执行证据。

## 工具与门禁

实现后运行静态校验：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" validate-code \
  --run-dir "<run_dir>" \
  --json
```

- `status: fail` 时按 blocker 修复；不要跳过校验或手工改哈希。
- 需要刷新关键字清单时，重新运行确定性推导并传入项目注册表：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" derive-automation-design \
  --run-dir "<run_dir>" \
  --project "<project>" \
  --keyword-registry "<registry.json>" \
  --json
```

- 引用关键字的用例代码仍需 `sync-automation-code` 更新清单，再进入 E-G2：

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" check-automation-gate \
  --gate E-G2 \
  --run-dir "<run_dir>" \
  --json
```

E-G2 失败时报告 `blockers` 并停止，不绕过门禁。

## 交接

关键字实现与静态校验完成后，把实现路径、签名和校验结果交给
`automation-code-generator` / `automation-debugger`；缺失能力或需要产品支持时升级给用户。
