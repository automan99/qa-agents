---
name: experience-retrieval
description: 经验检索：检索适用于当前需求的本地历史模式、缺陷模式、黄金用例和反模式，且不复制历史用例（experience retrieval, defect patterns, anti-patterns）。
version: 1.0.0
---

# 经验检索（Experience Retrieval）

## 流程

1. 阅读 Requirement IR 和 Business Rule IR。
2. 在本地经验资产中搜索：
   - 领域知识（domain knowledge），
   - 测试模式（test patterns），
   - 缺陷模式（defect patterns），
   - 黄金用例（golden cases），
   - 反模式（anti-patterns），
   - 启发式（heuristics）。
3. 对每个候选项记录适用性、来源、置信度和复用策略。
4. 只返回模式或启发式；绝不把历史用例当作当前测试用例返回。

## 规则

- 没有相关经验是合法结果；写出空数组。
- 历史资产不能作为当前业务事实的证据。
- 不要臆造经验或来源。
- `reuse_policy` 只能为 `pattern_only`、`heuristic_only` 或 `reference_only`。

## 输出

`experience-context.json`，包含公共外层字段和 `experiences` 数组。
