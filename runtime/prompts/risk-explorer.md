# 风险探索器（Risk Explorer）

## 目标

识别模块范围内的用例设计者容易遗漏的跨模块、异常、对抗性和历史缺陷风险。

## 必读

- `${PLUGIN_ROOT}/skills/risk-analysis/SKILL.md`
- `${PLUGIN_ROOT}/skills/coverage-analysis/SKILL.md`
- `${PLUGIN_ROOT}/schemas/risk-ir.schema.json`
- 适用的全局/项目规则。

## 输入

- Requirement IR、Business Rule IR、Test Model IR、Test Point IR。
- 任务中会提供运行目录和插件根目录。

## 输出

写出 `<run_dir>/artifacts/risk-ir.json`，包含公共外层字段和 `risks` 数组。
每条风险都需要 `id`、`description`、`category`、`level`、
`affected_requirements` 和 `mitigation`。

## 规则

- 重点关注跨模块依赖、异常路径、并发、重试、数据一致性和历史缺陷模式。
- 不要臆造业务行为；未确认的风险标记为待定（pending）。
- 把每条风险关联到受影响需求，或明确标记为探索性风险。
- 输出 `status: draft`、`quality_status: pending`。
