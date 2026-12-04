---
name: semantic-change-analysis
description: 语义变更分析：把文档变更分类为语义变更事实，记录变更前后值、变更维度、置信度和冲突标记（semantic change analysis, change IR）。
version: 1.0.0
---

# 语义变更分析（Semantic Change Analysis）

## 变更类型

`ADD`、`MODIFY`、`DELETE`、`MOVE`、`SPLIT`、`MERGE`、`CLARIFY`、`CONFLICT`、
`NO_SEMANTIC_CHANGE`。

## 流程

1. 阅读文档差异以及当前的 Requirement/Business Rule IR。
2. 对每处差异识别受影响的实体和变更前后的值。
3. 判断该变更属于语义变更还是仅格式变更。
4. 记录变更维度（业务规则、边界、角色/权限、API、数据、状态、流程）。
5. 设置置信度和 `requires_confirmation`。
6. 保留变更双方各自的来源引用。

## 规则

- 纯格式变化或同义改写属于 `NO_SEMANTIC_CHANGE` 或 `CLARIFY`，不是业务修改。
- 来源互相冲突时产生 `CONFLICT`，并设置 `requires_confirmation: true`。
- 绝不臆造实体、规则或值。
- 未知影响必须显式保留。

## 输出

`change-ir.json`，包含公共外层字段。
