---
id: boundary-value
name: 边界值分析（Boundary Value Analysis）
group: functional
description: 测试极限值、紧邻边界内侧和外侧的值。
guidance: 识别最小/最大值、紧邻内侧和外侧的值，以及每个边界之外的无效值。
signals:
- boundary
requires_info: []
status: active
order: 2
---

# 边界值分析（Boundary Value Analysis）

## 何时使用

数值范围、日期、字符串长度、集合大小、超时、配额，或任何显式限制。

## 流程

1. 识别来源中声明的最小值和最大值。
2. 加入紧邻边界内侧和外侧的值。
3. 加入每个边界之外的无效值。
4. 如果来源没有定义限制，记录为待定；不要臆造。

## 测试用例

- 最小值 - 1（如果有意义）
- 最小值
- 最小值 + 1
- 最大值 - 1
- 最大值
- 最大值 + 1

## 预期结果

每个值都必须有来自需求或业务规则的可观察、可判定结果。

## 反模式

- 只测标称值（nominal value）。
- 臆造来源从未声明的边界。
- 在来源没有精度规则时使用浮点相等比较。
