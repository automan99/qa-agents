---
name: test-strategy
description: 测试策略：设计风险驱动的测试策略，选择适用方法并说明理由，记录不适用方法和待定限制（test strategy, method selection）。
version: 1.0.0
---

# 测试策略（Test Strategy）

## 输入

Requirement IR、Business Rule IR、Experience Context、确定性生成的
`method-selection.json` 以及方法目录（method catalog）。

## 流程

1. 定义范围内（in-scope）和范围外（out-of-scope）区域。
2. 说明与需求和风险挂钩的测试目标。
3. 评估风险级别和测试维度。
4. 选择方法。对每种方法记录理由和覆盖的风险。
5. 记录不适用方法及原因。
6. 定义覆盖目标和关键场景。
7. 把未定义的阈值、超时和限制放入待定项。

## 方法选择指引

- 从 `method-selection.json` 出发；它已经把需求信号映射到方法，并在
  `requires_info` 中列出缺失信息。
- 使用每种方法在目录中的指引；不要臆造阈值。
- 只有在给出与需求或风险挂钩的理由时，才在方法选择结果之外新增方法。
- 把每个 `requires_info` 项都放入 `pending_items`。

## 反模式

- 对所有需求套用固定模板。
- 选择方法却不说明理由。
- 臆造阈值。
- 悄悄漏掉风险。

## 输出

`strategy-ir.json`，包含公共外层字段。
