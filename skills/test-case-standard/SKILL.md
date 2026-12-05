---
name: test-case-standard
description: 测试用例标准：编写符合 ISO/IEC/IEEE 29119-3 字段、满足 ISTQB 九项质量标准和义务证据要求、可执行可判定的验收测试用例（test case standard, ISO 29119-3, nine criteria）。
version: 2.0.0
---

# 测试用例标准（Test Case Standard）

## 必需字段（ISO/IEC/IEEE 29119-3）

| 字段 | 要求 |
|---|---|
| `case_id` | 稳定、唯一；工具平面权威，重复直接拒绝 |
| `title` | 简明说明测试意图 |
| `objective` | 非空，说明验证什么 |
| `module` | 稳定模块划分 |
| `priority` | 存在；可选 `priority_rationale` |
| `test_type` | 功能/异常/权限/状态/接口/非功能等 |
| `design_method` | 来自方法目录 |
| `preconditions` | 足以开始执行 |
| `test_data` | 具体值，不是“有效数据” |
| `steps` | 有顺序、可执行、无未定义占位符 |
| `expected_results` | 可观察、可判定 |
| `postconditions` | ≥1；无状态变化写“无状态变化” |
| `environment` | ≥1（版本、配置、数据环境） |
| `pass_fail_criteria` | ≥1，可机械判定 |
| `requirement_ids` | 追溯需求 |
| `rule_ids` | 适用时追溯规则 |
| `test_point_ids` | 追溯测试点 |
| `coverage_obligation_ids` | 追溯覆盖义务 |
| `coverage_evidence` | 按 `obligation_id` 逐条列出证据 |
| `risk_level` | LOW/MEDIUM/HIGH/CRITICAL |
| `source_refs` | 非空，稳定来源引用 |
| `inter_case_dependencies` | 可选；有依赖时写明 |
| `quality_self_check` | 九项自检结果 |
| `version`、`change_status`、`status` | 生命周期字段 |

## 义务证据

- `coverage_evidence` 是**按 `obligation_id` 键控的列表**，每条义务独立匹配
  `required_evidence`；不允许一个宽泛对象“代表”多条义务。
- 可推导 family（boundary/state/permission/decision/interface/data）使用
  `equals`/`enum`，且值等于生成器推导；自由文本 family 使用 `present`/`non_empty`。
- 一个用例可以覆盖多条义务，但每条都要有独立证据。
- 引用不存在的义务 ID → blocker。
- 有 L4 因子时，`test_data` 必须把元组中每个因子绑定到精确 level；部分绑定不算覆盖。

## 九项质量自检

每个用例提交前必须填写：

```json
"quality_self_check": {
  "correctness":      {"status": "pass", "note": "预期结果关联 REQ-ORDER-001 与 BR-AMOUNT-001"},
  "feasibility":      {"status": "pass", "note": "测试数据与权限已具备"},
  "necessity":        {"status": "pass", "note": "唯一意图：min_outside"},
  "understandability":{"status": "pass", "note": "无模糊词"},
  "traceability":     {"status": "pass", "note": "义务/需求/来源齐全"},
  "consistency":      {"status": "pass", "note": "命名符合模块规范"},
  "precision":        {"status": "pass", "note": "金额=0，错误码明确"},
  "completeness":     {"status": "pass", "note": "ISO 字段齐全"},
  "conciseness":      {"status": "pass", "note": "3 步"}
}
```

| 标准 | 自检要点 |
|---|---|
| Correctness 正确性 | 每条预期结果关联义务或来源；无矛盾预期 |
| Feasibility 可行性 | 前置条件、数据、环境、权限可满足 |
| Necessity 必要性 | `intent_hash` 唯一；非重复意图 |
| Understandability 可理解性 | 单一解释；无未定义占位符 |
| Traceability 可追溯性 | 所有 ID 存在；`source_refs` 非空 |
| Consistency 一致性 | 枚举、命名、格式、粒度一致 |
| Precision 精确性 | 数据是具体值；预期含可观察字段 |
| Completeness 完整性 | ISO 字段与执行信息齐全 |
| Conciseness 简洁性 | 步骤无无关冗余 |

`intent_hash` 由工具平面计算（需求/规则/义务 ID + 规范化 `test_data` +
`expected_results`）；代理不得自报。精确重复是 blocker；近似重复（Jaccard ≥ 0.85）
是 warning，由评审员判断。

## 禁用词

以下词单独出现且同处没有具体值或引用时判失败：

```text
适当、合适、正常、若干、合理、有效数据、一些、等等、视情况、按需、
appropriate、suitable、valid data、some、etc.、as needed
```

## 规则

- 不要重复用例，也不要把同一测试意图拆成多个近似重复用例。
- 不要臆造阈值、数据、角色、错误码或结果。
- 每个用例至少追溯到一个测试点、一个覆盖义务和一个来源引用。
- 一个用例可有多个预期结果，但每条都必须能独立判定。
- 拒绝路径要同时断言“无副作用”（状态未变、无消息、无账务）。
- 用例必须能在声明环境中执行；依赖关系写入 `inter_case_dependencies`。

## 反例

- 步骤“输入合适的金额” → Precision/Understandability 失败。
- 预期结果“系统正常工作” → Correctness/Precision 失败。
- 前置条件“环境已准备好” → Feasibility/Completeness 失败。
- 一个用例声称覆盖 8 条义务但没有逐条证据 → Necessity/Traceability 失败。
- 缺少 `postconditions` 或 `pass_fail_criteria` → Completeness 失败。
- 两个用例输入、预期、义务完全相同 → Necessity（精确重复）失败。

## ID 与输出

模块设计者生成临时 ID；工具平面才是权威。ID 重复会直接拒绝，不会悄悄改名。

输出 `test-case-ir.json` v2，包含公共外层字段。评审员按
`test-case-quality-review` 与 `review-rubric` 复核。
