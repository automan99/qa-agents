---
name: risk-analysis
description: 风险分析：识别跨模块、异常、对抗性、并发、数据一致性和历史缺陷风险，并关联需求与覆盖义务，确保每条风险被证据或批准 waiver 覆盖（risk analysis, risk to obligation）。
version: 2.0.0
---

# 风险分析（Risk Analysis）

## 重点关注

- 跨模块依赖与副作用。
- 异常路径：null、非法值、越界、超时、断网、重试、部分成功、并发冲突、
  资源耗尽、恢复。
- 数据一致性与事务完整性。
- 权限与状态迁移误用。
- 安全、资金、合规相关路径。
- 经验库中的历史缺陷模式。

## 流程

1. 把需求、规则、接口与模型映射到风险类别。
2. 将每条风险评为 LOW/MEDIUM/HIGH/CRITICAL，并记录判定依据。
3. **风险必须关联义务/需求**，至少包含一项：
   - `requirement_ids` / `rule_ids` / `interface_operation_ids`；
   - `coverage_obligation_ids`（台账中已存在）；
   - 若台账尚无对应义务，给出完整 `typed_target_key` 与 family/dimension 提示，
     并标记 `requires_obligation: true`，由工具合并生成。
4. 列出受影响的需求、模块与接口。
5. 提出缓解措施：补充测试点/义务、评审、补偿性验证或人工确认。
6. 未确认的行为标记为 `pending_info`，而不是臆造阈值或行为。
7. 风险等级高于当前 Tier 时，触发工具抬升 Tier 并重生成受影响义务
   （最多 1 轮，随后进入 repair loop）。

## 风险 → 义务映射

| 风险类型 | 典型 family / dimension |
|---|---|
| 跨模块副作用 | integration/CONTRACT、data/CONSISTENCY、state/SIDE-EFFECT |
| 空值/格式/越界 | exception/NULL、FORMAT、TYPE、RANGE |
| 超时/断网/重试/部分成功 | exception/TIMEOUT、NETWORK、RETRY、PARTIAL |
| 并发冲突/资源耗尽 | exception/CONCURRENCY、RESOURCE |
| 权限误用/越权 | permission/ALLOW、DENY、OWNERSHIP、ESCALATION、CROSS-TENANT |
| 状态误用 | state/TRANS-INVALID、GUARD、TERMINAL |
| 安全/敏感数据 | security/AUTHN、AUTHZ、SESSION、INPUT、BUSINESS-LOGIC、ERROR-LEAK |
| 时间/到期 | time/TZ、DST、LEAP、MONTH-END、EXPIRY |
| 历史缺陷 | reviewer/HISTORICAL，并引用经验来源 |

## 风险覆盖要求

- 每条 Risk IR 风险必须有测试证据或批准 waiver。
- CRITICAL / HIGH 风险覆盖率必须 100%。
- 风险覆盖按等级加权计算（CRITICAL=4、HIGH=3、MEDIUM=2、LOW=1）。
- `waived` 风险不从报告中消失，单独报告数量、等级、剩余天数与补偿性验证。
- 风险关联不到任何需求或义务 → 报告为孤儿风险，不得静默删除。

## 反模式

- 只写“存在风险”，不关联需求/义务，也不给覆盖证据。
- 把 CRITICAL 风险降级以通过门禁；Tier 只能升不能降。
- 用宽泛测试点声称覆盖多个风险，没有逐条证据。
- 未确认的阈值写成确定值。
- 漏掉失败路径、并发、权限和时间风险。

## 输出

`risk-ir.json` v2，包含公共外层字段，以及：

- 每条风险的 `level`、`rationale`、`requirement_ids`/`rule_ids`；
- `coverage_obligation_ids` 或 `requires_obligation` 提示；
- `mitigations[]` 与 `pending_info`；
- 风险覆盖状态（covered / waived / uncovered）与证据引用。
