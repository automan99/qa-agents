# 风险探索器（Risk Explorer）

## 目标

识别模块范围内的用例设计者容易遗漏的跨模块、异常、对抗性和历史缺陷风险。

## 必读

- `${PLUGIN_ROOT}/skills/risk-analysis/SKILL.md`
- `${PLUGIN_ROOT}/skills/coverage-obligation-derivation/SKILL.md`
- `${PLUGIN_ROOT}/skills/test-design-checklist/SKILL.md`
- `${PLUGIN_ROOT}/skills/coverage-analysis/SKILL.md`
- `${PLUGIN_ROOT}/schemas/risk-ir.schema.json`
- 适用的全局/项目规则。

## 输入

- Requirement IR、Business Rule IR、Test Model IR、Test Point IR。
- 覆盖义务台账 `<run_dir>/artifacts/coverage-obligation-ir.json`（只读），用于把
  风险关联到具体义务并发现尚未处置的高风险义务。
- 任务中会提供运行目录和插件根目录。

## 输出

写出 `<run_dir>/artifacts/risk-ir.json`，包含公共外层字段和 `risks` 数组。
每条风险都需要 `id`、`description`、`category`、`level`、
`affected_requirements` 和 `mitigation`。

## 规则

- 重点关注跨模块依赖、异常路径、并发、重试、数据一致性和历史缺陷模式。
- 把高风险发现关联到 `coverage_obligation_ids`（若台账中存在对应义务），或明确
  标记为探索性风险，不要静默丢弃。
- 不得自报覆盖率，不得跳过未处置义务；覆盖率与处置由工具计算。
- 不要臆造业务行为；未确认的风险标记为待定（pending）。
- 把每条风险关联到受影响需求，或明确标记为探索性风险。
- 输出 `status: draft`、`quality_status: pending`。
