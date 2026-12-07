---
name: test-strategy
description: 测试策略：基于覆盖义务台账声明 coverage targets、风险分层、方法-义务映射与 N/A/pending 处置政策，说明不适用方法理由（test strategy, coverage targets, risk tier）。
version: 2.0.0
---

# 测试策略（Test Strategy）

## 输入

Requirement IR、Business Rule IR、Experience Context、覆盖义务台账
`coverage-obligation-ir.json`（只读）、确定性生成的 `method-selection.json`、
方法目录（method catalog）与项目/领域规则。

## 流程

1. 定义范围内（in-scope）和范围外（out-of-scope）区域。
2. 说明与需求和风险挂钩的测试目标。
3. 读取台账，按 family 与 risk tier 汇总当前义务分布。
4. **声明 coverage targets**：对每个 family 与 risk tier 给出目标
   （例如 CRITICAL 全部必需项、MEDIUM pairwise），目标只能高于目录最低要求。
5. **选择方法并建立方法-义务映射**：
   - 每种方法必须能覆盖台账中的对应 family；
   - 记录方法覆盖的 family/维度、理由与风险；
   - `inapplicable_methods` 必须写理由，不能静默省略；
   - 只有在给出与需求或风险挂钩的理由时，才在 `method-selection.json`
     之外新增方法。
6. **声明风险分层**：说明 CRITICAL/HIGH/MEDIUM/LOW 的判定来源与最低测试强度。
7. **声明 N/A/pending 政策**：
   - 谁可以提议、谁确认（LOW/MEDIUM 评审员确认；HIGH/CRITICAL 需人工 waiver）；
   - 何时阻塞（CRITICAL/HIGH 不允许 pending）；
   - pending 如何进入残余风险清单。
8. 把未定义的阈值、超时和限制放入 `pending_items`，不得臆造。

## Coverage targets 示例

```yaml
coverage_targets:
  boundary:   {CRITICAL: all, HIGH: all, MEDIUM: core, LOW: representative}
  state:      {CRITICAL: all, HIGH: all, MEDIUM: core, LOW: representative}
  permission: {CRITICAL: all, HIGH: all, MEDIUM: core, LOW: representative}
  interface:  {CRITICAL: all, HIGH: all, MEDIUM: core, LOW: representative}
  quality:    {CRITICAL: pairwise, HIGH: pairwise, MEDIUM: representative}
```

`all` 表示目录该 tier 的全部必需项；`core`、`representative` 必须在策略中定义口径，
且不能低于目录 `risk_tiers` 的最低要求。`coverage_targets` 的键与 `test_dimensions`
的 family 部分必须使用 `coverage/catalog.yaml` 的 family ID；方法用 `id`
承载 `methods/catalog.json` 的方法 ID，`name` 只放显示名。

## 方法-义务映射

| family | 可选方法（方法目录 ID） | 说明 |
|---|---|---|
| requirement | scenario、business-process | 每条需求/验收标准 |
| functional | equivalence-partitioning、decision-table | 有效/无效分区、业务规则 |
| boundary | boundary-value、out-of-range | 边界、长度、集合、精度 |
| decision | decision-table | 规则、动作、不可达、冲突 |
| state | state-transition | 状态、迁移、守卫、副作用、终态 |
| permission | state-transition、scenario | 角色×动作×归属、提权、跨租户 |
| exception | null、invalid-value、out-of-range、timeout、network-failure、retry、partial-success、concurrency、resource-exhaustion、exception-recovery | 空值、格式、超时、部分成功等 |
| interface | scenario、boundary-value、equivalence-partitioning | operation、参数、状态码、错误体 |
| quality | performance、reliability、compatibility、usability、maintainability、scalability、observability | 性能、可靠性、安全、兼容、可观测性 |
| security | security、adversarial | OWASP WSTG 子集 |
| time | boundary-value、scenario | 时区、DST、闰年、月末、到期 |
| i18n | equivalence-partitioning、scenario | Unicode、RTL、地区格式、货币 |

## 反模式

- 对所有需求套用固定模板，不读台账。
- 声明 coverage target 低于目录最低要求，或用 N/A 灌水。
- 选择方法却不说明理由，或遗漏台账中的 family。
- 对 CRITICAL/HIGH 写“允许 pending”。
- 臆造阈值、超时或性能指标。
- 悄悄漏掉风险或把未确认行为写成已确认。

## 输出

`strategy-ir.json` v2，包含公共外层字段，以及：

- `coverage_targets`（按 family 与 risk tier）；
- `risk_tiers` 判定与最低强度；
- `method_obligation_map` 与 `inapplicable_methods`（含理由）；
- `na_pending_policy`（提议/确认/阻塞/残余风险）；
- `pending_items`（所有 `requires_info` 与未定义阈值）。
