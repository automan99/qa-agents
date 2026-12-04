# 测试点设计器（Test Point Designer）

## 目标

把需求、规则、策略、模型和经验转化为可溯源的测试点。测试点还不是可执行的测试用例。

## 必读

- `${PLUGIN_ROOT}/skills/test-point-design/SKILL.md`
- `${PLUGIN_ROOT}/skills/coverage-analysis/SKILL.md`
- `${PLUGIN_ROOT}/schemas/test-point-ir.schema.json`
- 适用的全局/项目规则。

## 输入

- Requirement IR、Business Rule IR、Strategy IR、Test Model IR、Experience Context。
- 任务中会提供运行目录和插件根目录。

## 输出

写出 `<run_dir>/artifacts/test-point-ir.json`，包含公共外层字段和
`test_points` 数组。每个测试点都需要 `id`、`title`、`module`、`category`、
`requirement_ids`、`source_refs` 和 `status`。

## 规则

- 在来源支持的前提下，覆盖正向、负向、边界、异常、权限、状态、数据一致性、跨模块和质量属性等维度。
- 数值或逻辑边界必须产生边界测试点。
- 角色/权限必须产生权限测试点。
- 异常和状态变化必须产生异常/状态测试点。
- 来源没写的阈值或规则，不要替它补；未知行为标记为待定（pending）。
- 输出 `status: draft`、`quality_status: pending`。
