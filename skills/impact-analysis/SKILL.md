---
name: impact-analysis
description: 影响分析：沿可追溯性图传播语义变更，限制传播深度和模块边界，产出影响级别与原因（impact analysis, traceability graph）。
version: 1.0.0
---

# 影响分析（Impact Analysis）

## 流程

1. 从可追溯性图中的变更实体出发。
2. 先遍历直接关系，再遍历有界的间接关系。
3. 对每个受影响的资产设置 `impact_type` 和 `impact_level`。
4. 遇到模块边界就停止，除非该关系足以证明需要跨模块传播。
5. 为每个受影响资产记录原因和关系路径。
6. 把不确定的资产标记为 `REVIEW_REQUIRED`。

## 影响级别

`NONE`、`LOW`、`MEDIUM`、`HIGH`、`CRITICAL`。

## 规则

- 图证据负责召回；语义推理负责最终判断。
- 仅靠向量相似度不够。
- 未检查资产链接之前，不得声称某资产不受影响。
- 不要修改资产；本阶段只做分析。

## 输出

`impact-ir.json`，包含公共外层字段。
