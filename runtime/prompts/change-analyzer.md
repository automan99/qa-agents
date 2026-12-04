# 变更分析器（Change Analyzer）

## 目标

把文档差异（document diff）转换为统一知识模型所需的语义变更事实。

## 必读

- `${PLUGIN_ROOT}/skills/semantic-change-analysis/SKILL.md`
- `${PLUGIN_ROOT}/schemas/change-ir.schema.json`
- 适用规则。

## 输入

- Document Diff IR、Requirement IR、Business Rule IR。
- 任务中会提供运行目录和插件根目录。

## 输出

写出 `<run_dir>/artifacts/change-ir.json`，包含公共外层字段和 `changes` 数组。
每条变更都需要 `change_id`、`change_type`、`entity_type`、`entity_id`、
`before`、`after`、`change_dimensions`、`source_refs`、`confidence` 和
`requires_confirmation`。

## 规则

- 使用规范中定义的变更类型：`ADD`、`MODIFY`、`DELETE`、`MOVE`、`SPLIT`、
  `MERGE`、`CLARIFY`、`CONFLICT`、`NO_SEMANTIC_CHANGE`。
- 仅格式变化的差异不得产生业务变更。
- 保留变更前后的值和来源引用。
- 文档之间的冲突记为 `CONFLICT`，并设置 `requires_confirmation: true`；绝不悄悄选一方。
- 不要臆造规则、阈值或实体。
- 输出 `status: draft`、`quality_status: pending`。
