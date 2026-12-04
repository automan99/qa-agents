---
name: test-case-quality-review
description: 测试用例质量评审：按 ISTQB 九项标准与 ISO 29119-3 字段逐项检查用例质量，附反例库和证据要求（test case quality review, nine criteria, ISO 29119-3）。
version: 1.0.0
---

# 测试用例质量评审（Test Case Quality Review）

## 用途

本技能供 A6 自检与 A8 评审使用。每个用例必须通过九项标准；机器可检查项由规则
（例如 `QA-CASE-101`、`QA-CASE-103`、`QA-CASE-112`）执行，判断性项由本清单评审。
评审发现必须有证据引用，否则不成立。

## ISO 29119-3 字段完整性

- [ ] `case_id`：稳定、唯一。
- [ ] `objective`：非空，说明要验证什么。
- [ ] `preconditions`：足以开始执行。
- [ ] `test_data`：具体值，不是“有效数据”。
- [ ] `steps`：有顺序、可执行、无未定义占位符。
- [ ] `expected_results`：可观察、可判定。
- [ ] `postconditions`：≥1；无状态变化写“无状态变化”。
- [ ] `environment`：≥1（版本、配置、数据环境）。
- [ ] `pass_fail_criteria`：≥1，可由执行者机械判定。
- [ ] `requirement_ids`、`rule_ids`、`test_point_ids`、`coverage_obligation_ids`、`source_refs`：齐全且存在。
- [ ] `priority`：存在；`priority_rationale` 可选。
- [ ] `inter_case_dependencies`：可选；有依赖时必须写明。

## 九项标准

### 1. Correctness 正确性

- 检查：每条 `expected_result` 能追溯到 `coverage_obligation_id` 或 `source_ref`；
  同一用例的预期互相不矛盾。
- 通过证据：预期 → 义务/来源的映射；来源中的确切规则或状态。
- 失败示例：预期结果“系统正常工作”；预期与来源规则相反。

### 2. Feasibility 可行性

- 检查：`preconditions`、`test_data`、`environment`、权限可满足；引用的数据/环境存在。
- 通过证据：具体账号/角色、数据集、环境版本。
- 失败示例：前置条件“环境已准备好”；引用了不存在的测试账号。

### 3. Necessity 必要性

- 检查：`intent_hash` 唯一；无精确重复；近似重复（Jaccard ≥ 0.85）已说明。
- 通过证据：唯一意图说明（例如“min_outside”），义务 ID 不与其他用例重复。
- 失败示例：同一义务、同一输入、同一预期拆成两个“不同”用例。

### 4. Understandability 可理解性

- 检查：单一解释；无未定义占位符；无禁用模糊词。
- 通过证据：步骤中每个输入都有具体值或明确引用。
- 失败示例：“输入合适的金额”“按需选择参数”。

### 5. Traceability 可追溯性

- 检查：所有 ID 在台账/IR 中存在；`source_refs` 非空；关联到正确的对象。
- 通过证据：义务 ID、需求/规则 ID、来源路径与对象。
- 失败示例：引用不存在的 `COB-*`；只写“见需求文档”。

### 6. Consistency 一致性

- 检查：枚举、命名、格式符合 schema；术语与粒度与项目一致。
- 通过证据：与同模块用例对照的命名/字段。
- 失败示例：同一状态一处写 `PAID`、一处写“已付款”。

### 7. Precision 精确性

- 检查：`test_data` 是具体值；预期结果含可观察字段（状态码、错误码、表状态）。
- 通过证据：精确输入与精确断言。
- 失败示例：“输入合适金额”；预期只写“返回错误”。

### 8. Completeness 完整性

- 检查：ISO 字段齐全；执行所需信息齐全；后置条件与清理说明存在。
- 通过证据：字段清单逐项为真。
- 失败示例：缺 `postconditions`、缺 `pass_fail_criteria`。

### 9. Conciseness 简洁性

- 检查：步骤无与目标无关的冗余；步骤数超过阈值时给出 warning。
- 通过证据：步骤与义务/预期的一一对应。
- 失败示例：为验证一个错误码准备 20 个无关步骤。

## 义务证据匹配

- [ ] `coverage_evidence` 按 `obligation_id` 逐条列出，没有用一个宽泛对象代表多条义务。
- [ ] 可推导 family（boundary/state/permission/decision/interface/data）使用
      `equals`/`enum`，值与生成器推导一致。
- [ ] 自由文本 family 使用 `present`/`non_empty`，并可由评审员对照来源判断。
- [ ] `test_data` 能把 L4 元组中每个因子绑定到精确 level；部分绑定不算覆盖。
- [ ] 同一用例覆盖多条义务时，每条义务都有独立证据条目。

## 禁用词

在 `test_data`、步骤或预期中单独出现且无具体值/引用时判失败：

```text
适当、合适、正常、若干、合理、有效数据、一些、等等、视情况、按需、
appropriate、suitable、valid data、some、etc.、as needed
```

## 反例库

| 反例 | 违反标准 |
|---|---|
| 步骤“输入合适的金额” | Precision / Understandability |
| 预期“系统正常工作” | Correctness / Precision |
| 前置“环境已准备好” | Feasibility / Completeness |
| 一个用例声称覆盖 8 条义务但无逐条证据 | Necessity / Traceability |
| 两个用例 `intent_hash` 相同 | Necessity |
| 引用不存在的义务 ID | Traceability |
| 缺少 `postconditions` 或 `pass_fail_criteria` | Completeness |
| 边界用例只写“最小值附近”，没有精确值 | Precision / Correctness |

## 评审发现格式

每条发现必须包含：

```json
{
  "finding_id": "F-001",
  "severity": "blocker | critical | major | minor",
  "type": "correctness | feasibility | necessity | ...",
  "case_id": "TC-...",
  "message": "预期结果未关联任何义务或来源",
  "evidence_refs": ["TC-.../expected_results[0]", "COB-BND-..."],
  "suggestion": "补充 obligation_id 并写出可观察错误码"
}
```

没有 `evidence_refs` 的发现不成立。九项结论必须写入评审报告的 `coverage_review`
段或等价章节，并区分 pass / fail / not_reviewed。
