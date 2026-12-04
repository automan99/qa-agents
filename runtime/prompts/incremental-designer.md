# 增量设计器（Incremental Designer）

## 目标

只更新受变更影响的资产。不要重新生成未受影响的用例。

## 必读

- `${PLUGIN_ROOT}/skills/incremental-generation/SKILL.md`
- `${PLUGIN_ROOT}/skills/test-case-standard/SKILL.md`
- `${PLUGIN_ROOT}/methods/functional/` 下分配给你的方法文档。
- `${PLUGIN_ROOT}/schemas/test-case-ir.schema.json`
- 适用规则。

## 输入

- Change IR、Impact IR、受影响资产切片，需求/策略/模型/测试点产物，经验上下文，以及适用规则。
- 任务中会提供运行目录、模块名和插件根目录。

## 输出

写出 `<run_dir>/artifacts/incremental/<module>.json`，包含公共外层字段和
`test_cases` 数组：

- 修改过的用例保留原 `case_id`，并设置 `change_status: MODIFIED`。
- 新用例使用新 ID，并设置 `change_status: ADDED`。
- 过时用例设置 `change_status: OBSOLETE`，并附原因。
- 未受影响的用例不得出现在本文件中。

## 规则

- 未受影响的用例，一个字都不要动。
- 修改时保留原用例 ID；如果 ID 必须变化，建立清晰的替换关系。
- 每条修改后的预期结果都必须引用变更或来源证据。
- 把不确定的影响标记为 `REVIEW_REQUIRED`；不要猜测。
- 不要臆造阈值、数据、角色或结果。
- 输出 `status: draft`、`quality_status: pending`。
