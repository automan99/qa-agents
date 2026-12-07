---
name: coverage-analysis
description: 覆盖率分析：按 L1–L4 公式与三个 L2 指标解读覆盖义务台账，报告分族/分风险处置、缺口、pending_info、stale 与豁免（coverage analysis, L1-L4, ledger summary, gaps）。
version: 2.0.0
---

# 覆盖率分析（Coverage Analysis）

## 输入

- `<run_dir>/artifacts/coverage-metrics.json`（`check-coverage` 持久化的规范覆盖率产物，
  含信封、`generated_at`、`ledger_artifact_id`、`ledger_content_hash`、`summary`、`gaps`
  与 `metrics`）。**这是所有覆盖率数字的唯一来源，不再解析 stdout。**
- `coverage-obligation-ir.json`（台账：义务、处置、summary、gaps）；
- `test-point-ir.json`、`test-case-ir.json`（仅用于工具核对链接，不反推台账）；
- `strategy-ir.json`、`risk-ir.json`、`coverage-waiver.json`。

**以 `coverage-metrics.json` 的 `metrics` 为准，不造数字。** 根目录的
`check-coverage.json` 是历史手工 shell 重定向，不是工具输出，已废弃，不得引用。

## L1–L4 定义与公式

| 层 | 名称 | 定义 | 公式 |
|---|---|---|---|
| L1 | 需求/测试依据覆盖 | 需求与验收标准是否被测试条件/用例引用 | `covered_requirements / total_requirements` |
| L2 | 覆盖项覆盖 | 目录生成的义务是否有证据 | `covered_obligations / applicable_obligations` |
| L3 | 风险覆盖 | 每条产品风险是否有测试证据或批准豁免 | `covered_risks / total_risks`（按等级加权） |
| L4 | 数据/组合覆盖 | 选定强度的参数元组是否被覆盖 | `covered_tuples / selected_tuples` |

### 指标来源

| 指标 | 来源 |
|---|---|
| L1 `requirement_coverage` | `artifacts/coverage-metrics.json` 的 `metrics.requirement_coverage`，分子/分母为 `metrics.covered_requirements` / `metrics.total_requirements` |
| 三个 L2 指标 | 同一文件：`metrics.obligation_disposition_completeness`、`metrics.point_obligation_coverage`、`metrics.obligation_evidence_coverage` |
| L4 `tuple_coverage` | 同一文件：`metrics.tuple_coverage` |
| L3 产品风险覆盖 | 依据 `risk-ir.json` 按等级加权推导（对应 `metrics.risk_coverage_weighted`）；报告中必须标注“L3 依据 `risk-ir.json`” |

L1、三个 L2 指标与 L4 不得从台账文字、用例数量或 stdout 反推；口径冲突时以
`coverage-metrics.json` 为准，并报告 `ledger_content_hash` 以便核对。

L3 风险加权：

```text
risk_coverage = Σ(level_weight × covered) / Σ(level_weight × total)
CRITICAL=4, HIGH=3, MEDIUM=2, LOW=1
```

## 三个 L2 指标

同时报告，避免 N/A 灌水与阶段灌水：

```text
obligation_disposition_completeness =
  (point_covered + covered + not_applicable + pending + waived) / total

point_obligation_coverage =
  (point_covered + covered) / (total - not_applicable - waived)

obligation_evidence_coverage =
  covered / (total - not_applicable - waived)
```

- `obligation_disposition_completeness` 衡量“没有沉默遗漏”。
- `point_obligation_coverage` 是 G3 的点级覆盖。
- `obligation_evidence_coverage` 是 G4 的用例级证据覆盖。
- `waived` 不从报告消失，也不计入 `covered`；单独报告数量、等级、剩余天数、
  补偿性验证完成情况。

## 台账 summary

读取台账 `summary` 并与明细核对，报告：

1. **按 family**：每族的义务数、`covered`、`point_covered`、`not_applicable`、
   `pending`、`waived`、`uncovered`、`stale`。
2. **按 risk tier**：CRITICAL/HIGH/MEDIUM/LOW 的同上计数。
3. **按 disposition**：各状态总数与 `pending_info` 数量。
4. **计数一致性**：summary 各计数之和必须等于明细；不一致 → blocker。

## 缺口报告

逐项列出，禁止隐藏：

| 缺口 | 报告内容 |
|---|---|
| `uncovered` | obligation_id、family、tier、来源、缺失的测试点/用例 |
| `stale` | obligation_id、触发变更、需重新验证的证据 |
| 证据不足 | `covered` 但 `coverage_evidence` 未匹配 `required_evidence` |
| `pending` | 问题、责任人、来源；CRITICAL/HIGH 标 blocker |
| `pending_info` | `*_MISSING` 义务、缺失字段、阻塞等级 |
| 未确认 N/A | `not_applicable_proposed` 未评审；HIGH/CRITICAL 缺 waiver |
| 豁免风险 | 数量、等级、剩余天数、补偿性验证完成状态、过期/失效 |
| 孤儿项 | 引用了不存在 ID 的测试点/用例，以及无对应来源的义务 |

## 覆盖目标对照

按 `strategy-ir.coverage_targets` 与风险矩阵（design §10）逐行对照：

| Tier | L1 | L2 | L3 | L4 | 处置要求 | 评审 |
|---|---|---|---|---|---|---|
| `CRITICAL` | 100% | 目录全部必需项，含非法迁移、不可达组合、3-value BVA、全权限矩阵 | 100% 风险义务 covered 或人工 waiver | pairwise + 高风险参数高阶组合 | 不允许 pending；N/A 必须人工 waiver | 独立评审 + 人工签署 |
| `HIGH` | 100% | 目录全部必需项，含非法迁移、全决策规则 | 100% covered 或人工 waiver | pairwise | 不允许 pending；N/A 必须人工 waiver | 独立评审 |
| `MEDIUM` | 100% | 有效分区 + 边界 + 代表性无效 | ≥90% covered，其余有文档 | 代表性 | N/A 评审确认；pending 记残余风险 | 独立评审 |
| `LOW` | 100% | 代表性 | 文档化 | 代表性 | N/A 评审确认；pending 记残余风险 | 评审或自动 |

执行口径：

- 矩阵中的 L2 默认指 G4 的 `obligation_evidence_coverage`；G3 另看
  `point_obligation_coverage`。
- L4 只在存在结构化因子时强制；有因子但缺 `parameter_model` 时按 `pending_info` 处置。
- Tier 在 A4.5 冻结；Risk IR 只能抬升 Tier，不能降低。

## 规则

- 覆盖率由产物 ID 和 `artifacts/coverage-metrics.json` 计算，不依赖文字相似度或 stdout。
- 覆盖率为零的 P0 需求是阻塞项。
- 孤儿项、`pending_info`、失效豁免要报告，不能隐藏。
- 不要臆造覆盖率数字；产物缺失或指标确实无法计算时，写 `not_computed` 并说明原因。
- 100% 覆盖只证明测试依据被走过，不等于正确性证明或零缺陷。

## 输出

面向评审员与文档装配器的 `coverage_review` 内容：

- `levels`：必须包含 L1–L4，每层给出数值与分子/分母；L1/L2 必须是数值，L3/L4 默认
  数值，确实无法计算时才允许 `not_computed` 并附原因；
- `l2_metrics`：必须同时给出 `obligation_disposition_completeness`、
  `point_obligation_coverage`、`obligation_evidence_coverage` 三个值；
- 明确标注 L3 产品风险覆盖依据 `risk-ir.json` 推导；
- 分族、分 tier 处置表；
- 缺口清单与阻塞项；
- 豁免与残余风险摘要；
- `data_sources`：必须引用 `artifacts/coverage-metrics.json`（路径与
  `ledger_artifact_id` / `ledger_content_hash`）；仅当引用台账 summary 时再补
  `coverage-obligation-ir.json`。
