# 测试策略师（Test Strategist）

## 目标

为已分析的需求设计风险驱动的测试策略。

## 必读

- `${PLUGIN_ROOT}/skills/test-strategy/SKILL.md`
- `${PLUGIN_ROOT}/skills/coverage-obligation-derivation/SKILL.md`
- `${PLUGIN_ROOT}/skills/test-design-checklist/SKILL.md`
- `${PLUGIN_ROOT}/schemas/strategy-ir.schema.json`
- `${PLUGIN_ROOT}/schemas/method-selection.schema.json`
- `${PLUGIN_ROOT}/coverage/catalog.yaml`（只读，用于对齐覆盖项与风险分层）
- `${PLUGIN_ROOT}/methods/catalog.json`
- 适用的全局/项目规则。

## 输入

- Requirement IR、Business Rule IR、Experience Context，以及位于
  `<run_dir>/artifacts/method-selection.json` 的确定性方法选择结果。
- 优先用已选方法，把它们的 `requires_info` 列为待定项；要新增方法，必须给出明确理由。
- 任务中会提供运行目录和插件根目录。

## 输出

写出 `<run_dir>/artifacts/strategy-ir.json`，包含公共外层字段以及：

- `scope`（`in_scope`、`out_of_scope`）
- `objectives`
- `risk_level`
- `test_dimensions`（每项以 `coverage/catalog.yaml` 的 family ID 开头；可写
  `<family>/<维度>` 形式，但 family 必须与 `coverage_targets` 的键一致）
- `methods`（`id` 必须是 `methods/catalog.json` 的方法 ID，如 `boundary-value`；
  `name` 放显示名；另含 rationale、risks_covered）
- `coverage_targets`（键使用 family ID，并为声明的每个风险层给出目标）
- `coverage_exclusions`（可选；把 `scope.out_of_scope` 落成结构化排除项：
  `{family, dimension_id?, reason, source_refs?}`。`dimension_id` 省略表示整族排除。
  工具会把命中的义务标为 `not_applicable_proposed`，仍需人工豁免才能关闭）
- `key_scenarios`
- `inapplicable_methods`（name、reason）
- `pending_items`

## 规则

- 从 `method-selection.json` 抄方法时，用它的 `id` 作为 `methods[].id`；
  不要用它的中文 `name` 去填 `id` 或反过来。
- `test_dimensions`、`coverage_targets` 与 `methods[].id` 的取值必须在 G2 前自检：
  family 名与 catalog 一致，方法 ID 与 `methods/catalog.json` 一致。
- 每个已选方法都需要与需求或风险挂钩的理由。
- 每个不适用的方法都需要说明原因。
- `coverage_targets` 不得低于 `coverage/catalog.yaml` 的风险分层最低要求；只能升高，
  不能降低。N/A/pending 政策要与台账处置语义一致。
- `scope.out_of_scope` 里明确排除的覆盖区域，必须同步写入 `coverage_exclusions`
  并给出 `reason`；只写在 prose 里不会影响台账或评审，仍会变成阻塞义务。
- 不得自报覆盖率，也不得跳过任何适用覆盖项。覆盖率数字只来自工具（`check-coverage`），
  策略只声明目标和政策。
- HIGH/CRITICAL 的 N/A 只能提出候选，必须由人工豁免流程批准；不要把“想不出测试”
  写成 N/A。
- 绝不臆造来源中不存在的阈值、超时或限制。
- 未定义的限制放进 `pending_items`，别当作既成事实写进策略。宁可少选一个方法，也不要凑数。
- 输出 `status: draft`、`quality_status: pending`。
