---
name: regression-review
description: 回归评审：验证未受影响资产保持不变、已变更资产保持一致，并给出回归结论（regression review, verdict）。
version: 1.0.0
---

# 回归评审（Regression Review）

## 流程

1. 将未受影响资产与基线比较：除版本/血缘（lineage）元数据外，内容必须一致。
2. 检查每个已变更资产都出现在变更集中，且动作合法。
3. 检查修改过的用例保留稳定 ID，或声明了替换关系。
4. 检查新增用例回溯到已变更的需求/测试点。
5. 对相关的未变更用例进行回归风险评估。
6. 给出结论：`pass`、`fail` 或 `review`。

## 规则

- 未受影响用例出现任何未列出的改动都算回归。
- 缺少证据属于发现，不能算通过。
- 不要编辑产物；只报告发现。
- 报告定稿时 `review_status` 必须为 `COMPLETE`。

## 输出

`regression-report.json`，包含公共外层字段。
