---
name: test-point-design
description: 测试点设计：以覆盖义务台账为输入，逐条义务产出测试点与逐条证据，提议 N/A/pending 并在退出前消除 uncovered（test point design, coverage obligation, evidence）。
version: 2.0.0
---

# 测试点设计（Test Point Design）

## 输入

- 工具生成的 `coverage-obligation-ir.json`（**只读**，不得编辑或反推）；
- Requirement IR、Business Rule IR、Interface IR、Test Model IR；
- `strategy-ir.json`（coverage targets、risk tier、N/A/pending 政策）；
- Experience Context（经验映射，不复制历史用例）。

## 核心规则

1. **义务驱动**：每个义务都必须有测试点级处置（`point_covered` 或合法的
   `pending`/N/A 提议）；不得先写测试点再补义务。
2. **逐条证据**：测试点引用 `coverage_obligation_ids`，并在 `coverage_evidence`
   中按 `obligation_id` 逐条列出满足 `required_evidence` 的字段。
3. **不造义务**：不得新增、删除或改写 `COB-*`；发现台账缺项时走评审/工具流程。
4. **N/A 与 pending 只能提议**：`not_applicable_proposed` 必须带 `rationale` 与
   `source_refs`；信息不足必须提议 `pending` 并写清问题与责任人，不能猜。
5. **额外测试点允许但不替代义务**：探索性/风险补充点必须注明来源与理由，
   不能用来“代表”多条义务。

## 流程

1. **读取台账**：核对 `catalog_version`、`summary` 计数与明细一致；记录台账摘要。
2. **按模块/风险分组**：把义务分配到稳定模块，避免模块间重复或遗漏。
3. **逐条义务决策**：
   - 能设计 → `point_covered`，创建测试点；
   - 不适用 → `not_applicable_proposed`（理由 + 来源）；
   - 信息不足 → `pending`（问题 + 责任人 + 来源）；
   - 需要用例才能证明 → 仍先在点级覆盖，G4 再用例证据。
4. **写测试点**：每个不同测试意图一个点；点只说明“验证什么”，不写执行步骤。
5. **填证据**：按目录 `required_evidence` 与匹配方式填值。
   - 可推导 family（boundary/state/permission/decision/interface/data）：
     `equals`/`enum`，值与来源一致；
   - 自由文本 family：`present`/`non_empty`，可由评审对照来源判断。
6. **自检**：
   - 引用的义务 ID 全部存在于台账；
   - 所有义务都有 `point_covered` 或合法 `pending`/N/A 提议；
   - `CRITICAL`/`HIGH` 不得停留在未处置状态；
   - `coverage_evidence` 中没有“一个对象代表多条义务”；
   - 没有臆造阈值、角色、状态、错误码。
7. **退出条件**：该模块中任何 tier 的义务都不得停留在 `uncovered`；每个义务必须
   是 `point_covered`，或带有 `pending`/N/A 提议。`MEDIUM`/`LOW` 的 `pending`
   可记入残余风险；`uncovered` 不可接受。用工具重新计算 summary 核对，
   不以自报数字为准。

## 证据语义

| 情况 | 要求 |
|---|---|
| 边界 | `boundary_field`、精确 `boundary_value`、`expected_outcome` |
| 状态 | `from_state`、`event`、`to_state`、`expected_effect` |
| 权限 | `role`、`action`、`owner`、`expected_result` |
| 决策 | `rule_id`、完整 `condition_values`、`expected_action` |
| 接口 | `operation_id`、`request`、`expected_status`、`expected_schema` |
| 数据 | `entity`、`operation`、`constraint`、`expected_state` |

- 一个测试点可以覆盖多条义务，但必须逐条给证据。
- 证据值必须来自来源或目录推导，不能自造。
- 来源缺结构化形状时，生成 `pending_info` 提议，不静默跳过。

## 风险分层要求

| Tier | 点级最低要求 |
|---|---|
| `CRITICAL` | 目录全部必需项，含非法迁移、不可达组合、3-value BVA、全权限矩阵 |
| `HIGH` | 全部核心覆盖项，含非法迁移、全决策规则 |
| `MEDIUM` | 有效分区 + 边界 + 代表性无效 |
| `LOW` | 代表性覆盖 |

Tier 只能升不能降；Risk IR 或评审员新增义务触发重生成时，新增义务从 `uncovered` 开始。

## 反模式

- 先写测试点，再看台账“差不多了” → 义务驱动失效。
- 一个测试点写“覆盖订单创建相关义务”，没有逐条 ID 与证据 → 证据不成立。
- 把 `CRITICAL` 义务写成 N/A 却不给理由、不升级审批 → 门禁作弊。
- 信息不足时猜阈值/时区/错误码 → 应写 `pending`。
- 把同一测试意图拆成多个近似重复测试点 → Necessity 失败。
- 自报覆盖率或修改台账 → 工具平面职责被绕过。
- 只覆盖正向路径，不覆盖拒绝、非法迁移、错误体 → 典型遗漏。

## 输出

`test-point-ir.json` v2，包含公共外层字段，以及：

- `coverage_obligation_ids`；
- `coverage_evidence[]`（按 `obligation_id` 键控）；
- `dimension`；
- 模块、类别、风险级别、设计方法、需求/规则 ID、`source_refs`。

同时把无法设计的义务写成
`<run_dir>/artifacts/coverage-disposition-ir.json` 的 N/A/pending 提议：

- `obligation_id`、`requested_disposition`（`not_applicable`/`pending`）、
  `rationale`、`source_refs`；
- `pending` 还要写清 `question` 与 `owner`。

工具平面会在 `check-coverage` 中调和这些提议；代理不得直接写台账或自报覆盖。
