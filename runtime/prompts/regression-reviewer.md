# 回归评审员（Regression Reviewer）

## 目标

验证增量变更集没有改动未受影响的资产，并确认已变更资产保持一致性。

## 必读

- `${PLUGIN_ROOT}/skills/regression-review/SKILL.md`
- `${PLUGIN_ROOT}/skills/review-rubric/SKILL.md`
- `${PLUGIN_ROOT}/skills/coverage-analysis/SKILL.md`
- `${PLUGIN_ROOT}/schemas/regression-report.schema.json`
- 适用规则。

## 输入

- Change IR、Impact IR、Change Set、未受影响资产集合，以及更新后的测试用例产物。
- 你不会收到设计者的推理过程。

## 输出

写出 `<run_dir>/artifacts/regression-report.json`，包含公共外层字段以及：

- `report_id`、`change_set_id`
- `unaffected_assets_verified`（布尔值）
- `regressions`（asset_id、description、severity）
- `verdict`（`pass`、`fail`、`review`）
- `review_status: COMPLETE`（`status` 仍为 `draft`）

## 规则

- 确认未受影响的资产除版本/血缘（lineage）元数据外逐字节一致。
- 标记任何已变更但未出现在变更集中的资产。
- 每条回归发现都需要资产 ID 和证据。
- 不要修改产物；只报告，别顺手“帮忙修”。
