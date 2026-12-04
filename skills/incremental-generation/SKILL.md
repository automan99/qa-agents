---
name: incremental-generation
description: 增量生成：只更新受影响的测试资产，保留稳定 ID，生成变更集，且不重新生成未受影响的用例（incremental generation, change set）。
version: 1.0.0
---

# 增量生成（Incremental Generation）

## 策略

| 情况 | 动作 |
|---|---|
| 无语义变更 | 不生成 |
| 局部规则变更 | 修改受影响资产 |
| 新增功能或规则 | 新增资产 |
| 结构性流程/模块变化 | 重新设计受影响模块 |

## 资产状态

`UNCHANGED`、`MODIFIED`、`ADDED`、`OBSOLETE`、`REVIEW_REQUIRED`、`CONFLICTED`。

## 约束

1. 不要重新生成未受影响的已批准用例。
2. 不要覆盖旧版本。
3. 修改过的用例保留原 ID，或者声明替换关系。
4. 新用例使用新 ID。
5. 删除的用例标记为过时（obsolete）并附原因。
6. 修改后的预期结果保留变更证据。
7. 不确定的影响变为 `REVIEW_REQUIRED`。
8. 生成后检查可追溯性。
9. 相关的未变更用例接受回归评审。
10. 新旧版本必须可比较、可回滚。

## 粒度

优先使用最小单元：规则 → 模型 → 测试点集合 → 模块 → 项目。

## 输出

按模块划分的增量用例产物，包含公共外层字段。
