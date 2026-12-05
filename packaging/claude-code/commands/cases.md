---
description: ATD 用例导入、导出与 legacy 字段映射：Case YAML 与运行内 test-case-ir 之间转换
argument-hint: import <source> --run-dir <run> --project <id> | export <test-case-ir.json> --out <dir> | map --run-dir <run> --mapping <file> [--apply]
---

# ATD Cases —— 用例导入、导出与 legacy 映射

仓库中的 Case YAML 是团队的编写与评审格式；运行目录中的 `test-case-ir.json` 是规范化
后的唯一真相。两个方向的转换都由工具平面完成，代理不得手工搬运字段或同时写两种来源。

## 导入

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" import-cases \
  --source "<file-or-dir>" \
  --run-dir "<run_dir>" \
  --project "<project>" \
  --json
```

对应 `/atd-test-design:cases import <source> --run-dir <run> --project <id>`。

- `--source` 可以是单个 `.yaml` / `.yml` 文件或目录；目录按模块逐个导入，不要求全仓一次迁移。
- 导入写出 `<run_dir>/artifacts/test-case-ir.json` 和 `<run_dir>/artifacts/import-report-ir.json`。
- `--dry-run` 只计算并报告，不写产物；用于在正式导入前检查 `unresolved` 和 `ambiguous` 条目。
- `--task <id>` 可选，写入产物信封的 `task_id`。
- `--json` 输出用例 IR 路径、报告路径、`summary` 和 `unresolved` 列表。
- 导入只做确定性规范化（`version: 1`、`status: draft`、`source_refs` 从路径生成）；
  `design_method`、`test_point_ids`、`requirement_ids` 缺失时进入 `unresolved`，绝不编造。
- `source_hash` 绑定源文件；源 YAML 变化后必须重新导入，运行内旧 IR 不会自动更新。

## 导出

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" export-cases \
  --ir "<run_dir>/artifacts/test-case-ir.json" \
  --out "<out_dir>"
```

对应 `/atd-test-design:cases export <test-case-ir.json> --out <dir>`。

- 导出以 `test-case-ir.json` 为唯一真相，写出 Case YAML v2 文件并返回新增/更新的文件列表。
- 往返必须稳定：`YAML → IR → YAML` 幂等；`content_hash` 基于规范化 IR，不基于原始 YAML 文本。
- 顶层字段保持 `case_code`、`name`、`path`、`case_type`、`priority`、`test_method`、
  `content`、`x-auto-keyword`、`demand_id`、`extension_fields`、`tags`。
- 顶层不写 `test_type`：ATD 的 `test_type` 映射为 `case_type`，ATD 专有字段放进
  `extension_fields`。
- `case_type` 只能是 `功能用例 / 性能用例 / 可靠性用例 / 兼容性用例 / 安全性用例`；
  `priority` 只能是 `BVT / Level1 / Level2 / Level3`，ATD 的 `P0–P3` 按此映射导出。
- 导出是只读视图；不要用导出结果反向覆盖运行内 IR。

## 映射 legacy 字段

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" map-legacy-cases \
  --run-dir "<run_dir>" \
  --mapping "<mapping.json|mapping.yaml>" \
  [--apply] \
  [--json]
```

对应 `/atd-test-design:cases map --run-dir <run> --mapping <file> [--apply]`。

- 映射文件显式给出每个用例的 `case_id` 以及 `requirement_ids`、`test_point_ids`、
  `design_method`、`test_data` 中的任意子集；工具只应用文件里提供的字段，不编造默认值。
- 默认 dry-run：只计算并返回映射报告，不写任何产物；加 `--apply` 才更新
  `<run_dir>/artifacts/test-case-ir.json` 与 `import-report-ir.json`，并写出
  `legacy-mapping-ir.json`。
- 只填充缺失或为空的顶层字段；已有非空值不覆盖，记入报告的 `skipped_fields`。
- `case_id` 必须存在于运行内用例；未知 ID 直接报错，不会部分应用。
- 只有全部用例都具备 `requirement_ids`、`test_point_ids`、`design_method`、
  `test_data` 时，`publish_eligible` 才会置为 true；否则保持 false 并列出剩余 `unresolved`。
- 对同一映射重复执行幂等：用例字段与 `publish_eligible` 不变。

## 单一可写来源

- 一个用例集只能有一个可写来源，由 `case-set-manifest` 声明 `source_format: yaml | json`。
- 同一用例集同时存在 YAML 与 JSON 且内容不一致时，导入报 `E_DUAL_SOURCE` 并拒绝继续。
  遇到该错误时停止，要求用户声明可写来源或移除重复来源；不得自行选择其中一边继续。

### 声明与校验清单

`case-set-manifest` 是**源码管理文件**，写在该用例集目录下（`case-set-manifest.json|yaml|yml`），
用来声明这一组用例唯一可写的来源格式；它不是运行产物，也不套 run envelope。

```bash
# 扫描用例集并写出清单（默认写入）
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" create-case-set-manifest \
  --source-root "<case-set-dir>" \
  [--format yaml|json] \
  [--json]

# 校验清单与用例源是否一致
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" validate-case-set-manifest \
  --source-root "<case-set-dir>" \
  [--json]
```

- `create-case-set-manifest` 默认写入；`--dry-run` 只计算、不写清单。
- 省略 `--format` 时按目录内容推断：只有 YAML 或只有 JSON 时自动确定；同时存在两种
  来源且内容不一致时直接报 `E_DUAL_SOURCE` 并退出码 1，必须显式声明 `--format` 或移除
  其中一侧，不得自行选择。
- `case_count` 统计的是**用例文件数**，不是文件内部的用例条数；同一个文件里写多条用例也只算 1。
- 已有清单声明了不同的 `source_format` 时报 `E_MANIFEST_CONFLICT`，不覆盖原清单。
- 清单变化（例如新增/删除用例文件）后重新执行 `create-case-set-manifest`；清单应随
  用例源一起提交到版本库，不要手工改 `content_hash`。
- `validate-case-set-manifest` 检查清单字段、`source_root` 越界、`case_count` 与实际文件数
  以及是否同时存在 YAML 与 JSON；`ok` 为 false 或检测到 `E_DUAL_SOURCE` 时退出码 1。

## legacy-yaml 与发布资格

- 存量 Case YAML 导入默认标记 `import_profile: legacy-yaml`，运行同时写入
  `publish_eligible: false`。
- legacy profile 可以继续设计与自动化，但门禁按 legacy 口径放宽；它不能发布 v2 基线。
- 只有完成 `map-legacy-cases`（把 legacy 用例关联到需求、测试点和测试数据）并让所有用例
  完整后，运行才具备发布 v2 基线的资格。
- 不要通过手工修改 IR、映射报告或 `publish_eligible` 绕过该限制；缺字段时按映射报告的
  `remaining_unresolved` 补充映射文件后重新执行。
