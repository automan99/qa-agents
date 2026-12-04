---
name: experience-mining
description: 经验挖掘：从评审、缺陷、变更分析和回归报告中挖掘候选测试设计经验，留待专家评审（experience mining, candidate assets）。
version: 1.0.0
---

# 经验挖掘（Experience Mining）

## 生命周期

```
来源 → 抽取 → 规范化 → 适用性分析
→ 专家评审 → 发布 → 复用 → 有效性复盘
→ 升级或废弃
```

## 来源

- 专家评审意见。
- 历史测试用例。
- 真实缺陷与漏测复盘。
- 变更分析与回归报告。
- 黄金数据集（golden dataset）结果。
- 优秀测试设计。
- 失败测试设计。

## 候选字段

`id`、`content`、`source`、`applicability`、`trigger_conditions`、
`confidence`、`validation_status`、`reuse_count`、`version`、`status`。

## 规则

- 挖掘出的资产初始状态为 `candidate`。
- 绝不自动发布。
- 不要复制用例；只抽取可复用的模式或反模式。
- 为每个候选引用来源证据。
- 未验证的候选不得当作既定知识使用。

## 输出

`candidate-experience.json`，包含公共外层字段。
