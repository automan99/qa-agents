---
name: test-case-standard
description: 测试用例标准：编写可执行、可判定的验收测试用例，包含前置条件、测试数据、步骤、预期结果、可追溯性、优先级和变更状态（test case standard）。
version: 1.0.0
---

# 测试用例标准（Test Case Standard）

## 必需字段

`case_id`、`title`、`module`、`priority`、`test_type`、`design_method`、
`preconditions`、`test_data`、`steps`、`expected_results`、`requirement_ids`、
`rule_ids`（适用时）、`test_point_ids`、`risk_level`、`source_refs`、
`version`、`change_status`、`status`。

## 质量规则

- 前置条件必须足以开始执行。
- 测试数据必须具体；不要只写“有效数据”而不说明具体内容。
- 步骤必须可执行、有顺序。
- 预期结果必须可观察、可判定；不要写“工作正常”。
- 每个用例至少追溯到一个测试点和来源引用。
- 不要重复用例，也不要把同一个测试意图拆成多个近似重复的用例。
- 不要臆造阈值、数据、角色或结果。
- 一个用例可以有多个预期结果，但每一条都必须能独立判定。

## ID

模块设计者生成临时 ID。工具平面才是权威；ID 重复会直接拒绝，不会悄悄改名。

## 输出

`test-case-ir.json`，包含公共外层字段。
