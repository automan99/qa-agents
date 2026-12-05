---
id: equivalence-partitioning
name: 等价类划分（Equivalence Partitioning）
group: functional
description: 将输入和条件划分为有效/无效等价类。
guidance: 列出每个输入，按预期行为划分等价类，每个类选择一个代表值，并包含无效类。
signals:
- inputs
- criteria
requires_info: []
status: active
order: 1
---

# 等价类划分（Equivalence Partitioning）

## 何时使用

输入或条件可按相同预期行为划分为不同的有效类和无效类时。

## 流程

1. 列出每个输入或条件。
2. 划分为有效类和无效类。
3. 每个类选择一个代表值。
4. 对数值类结合边界分析。
5. 确保每个类至少有一个被覆盖的代表值。

## 规则

- 等价类由预期行为定义，而不是任意数值区间。
- 无效类需要来源中可观察的拒绝或错误行为。
- 不要创建来源不支持的等价类。

## 反模式

- 每个取值一个用例，而不是每个等价类一个用例。
- 遗漏无效类。
- 对未定义的输入类假想行为。
