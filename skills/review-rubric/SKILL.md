---
name: review-rubric
description: 评审评分表：通过双推导（遗漏狩猎 + 证据/九项评审）独立完成 G4 评审，检查覆盖义务、证据、豁免与评分，输出 review-report（review rubric, G4, dual derivation, omission hunt）。
version: 2.0.0
---

# 评审评分表（Review Rubric）

## 双推导评审

G4 评审分两遍，顺序不可交换：

1. **第一遍：遗漏狩猎**（`omission-hunt` 技能）
   - 只用 `review-input/` 中经过允许列表净化的来源 IR、目录、风险与显式净化的
     规则事实（经验事实仅当 sanitizer 放入 `review-input/`）；不得直接读取
     `review-input/` 之外的仓库文件；
   - **禁止读取**设计侧台账、测试点、用例、处置提议与豁免；
   - 独立产出 `review-obligations.json`；评审员义务必须全部进入台账并获得处置，
     未处置 → blocker。
2. **第二遍：证据与九项质量评审**
   - 第一遍义务并入台账后、第二遍开始前，必须重跑 `check-coverage` 刷新
     `<run_dir>/artifacts/coverage-metrics.json`，使其包含第一遍合并的义务；
   - 读取台账、测试点、用例、证据与刷新后的覆盖率产物；
   - 按 `coverage-analysis` 核对 L1–L4 与缺口；
   - 按 `test-case-quality-review` 给出九项标准结论；
   - 产出 `review-report.json`。

独立性由工具强制：检查 `review-input/manifest.json` 与审计事件，确认第一遍未读取
`test-point-ir`/`test-case-ir`/台账/处置提议。绕过路径防护 → blocker，评审无效。
不得参考设计者推理过程、思维链或其他评审员意见。

## 评分（G4，满分 100）

| 维度 | 分值 | 检查 |
|---|---|---|
| 需求可追溯性 | 20 | 需求/规则/测试点/义务/来源链完整 |
| 测试覆盖率 | 25 | L1–L4、分族处置、义务证据覆盖 |
| 测试方法适用性 | 20 | 方法与 family/风险匹配，不适用有理由 |
| 用例可执行性 | 20 | ISO 字段、九项标准、具体数据与断言 |
| 风险识别 | 10 | Risk IR 风险均有证据或批准 waiver |
| 文档质量 | 5 | 术语、结构、可读性、无矛盾 |

阈值：≥90 通过；80–89 需要修复并重新评审；<80 判定失败或转人工（human）。
评分必须附逐项证据，不能只给分数。

## 硬性阻塞项

- 缺少关键需求或引用不存在的 ID。
- 违反强制规则（mandatory rule）。
- 核心业务规则互相矛盾；文档冲突未确认。
- 关键用例没有可判定的预期结果。
- 来源无法追溯。
- 变更后仍存在未解决的严重影响。
- `CRITICAL`/`HIGH` 义务为 `uncovered` 或 `stale`。
- `covered` 义务缺少用例级证据，或证据不匹配 `required_evidence`。
- `HIGH`/`CRITICAL` 的 N/A 缺人工 waiver；任何无效/过期/摘要不匹配的 waiver。
- `CRITICAL`/`HIGH` 存在 `pending`；`pending_info` 被静默丢弃。
- 评审员第一遍产生的义务未全部进入台账/未处置。
- 台账 summary 与明细计数不一致；重复 `obligation_id`；`intent_hash` 精确重复。
- 评审员独立性失效（第一遍读取了禁止产物）。
- 用例缺少九项自检、ISO 字段或义务证据。
- 豁免责任冲突、缺补偿性验证、超期或签名无效。

## 九项标准结论

`review-report.json` 必须包含九项结论，区分 pass / fail / not_reviewed：

- Correctness 正确性
- Feasibility 可行性
- Necessity 必要性
- Understandability 可理解性
- Traceability 可追溯性
- Consistency 一致性
- Precision 精确性
- Completeness 完整性
- Conciseness 简洁性

判断性项由评审员对照来源确认；机器可检查项引用规则结果（例如 `QA-CASE-101`、
`QA-CASE-103`、`QA-CASE-112`）。失败项必须写明用例 ID 与证据。

## 覆盖评审段

报告必须包含 `coverage_review`，并以 `<run_dir>/artifacts/coverage-metrics.json` 为唯一
覆盖率数字来源：

- `levels`：必须包含 L1–L4。L1/L2 必须是数值；L3/L4 是数值，或 `not_computed` 并附原因；
- `l2_metrics`：必须同时给出 `obligation_disposition_completeness`、
  `point_obligation_coverage`、`obligation_evidence_coverage` 三个值；
- 所有覆盖数字必须与 `artifacts/coverage-metrics.json` 的 `metrics` 一致；不一致即 blocker；
- L3 产品风险覆盖标注为依据 `risk-ir.json` 推导；
- 分 family、分 risk tier 的处置表；
- `uncovered`、`stale`、`pending`、`pending_info` 缺口；
- 遗漏狩猎发现（`review-obligations.json` 摘要与处置状态）；
- 豁免清单（数量、等级、剩余天数、补偿性验证）；
- 九项质量结论；
- `data_sources`：必须引用 `artifacts/coverage-metrics.json`（路径与
  `ledger_content_hash`），不得引用根目录 `check-coverage.json`。

第一遍遗漏狩猎只能读 `review-input/`，不读取该覆盖率产物；第二遍才按上述要求读取
`artifacts/coverage-metrics.json` 并核对数字。

## 发现格式

每条发现包含：

```json
{
  "finding_id": "F-001",
  "severity": "blocker | critical | major | minor",
  "type": "coverage | evidence | traceability | quality | independence | waiver",
  "message": "ROLE-CLERK 取消他人订单的义务没有用例证据",
  "evidence_refs": ["COB-PERM-7a1b...", "test-case-ir.json#TC-018"],
  "suggestion": "补充拒绝路径用例并逐条匹配 required_evidence"
}
```

没有 `evidence_refs` 的发现不成立。severity 为 blocker 的发现必须使结论不能为 pass。

## 结论

- `pass`：≥90，无 blocker/critical，九项无 fail。
- `repair`：80–89 或有可修复的 critical，回到对应阶段修复。
- `fail`：<80、存在 blocker，或独立性失效。
- `human`：需要业务/安全/合规决策或人工豁免审批。

## 输出

`review-report.json`，包含公共外层字段、评分、发现、`coverage_review` 与九项结论。
