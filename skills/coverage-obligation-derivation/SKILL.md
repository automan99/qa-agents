---
name: coverage-obligation-derivation
description: 覆盖义务推导：解释覆盖项目录、适用谓词、确定性生成规则、稳定 obligation ID 与 pending_info 语义，供工具文档与代理共用（coverage obligation, ledger, catalog, pending_info）。
version: 2.0.0
---

# 覆盖义务推导（Coverage Obligation Derivation）

## 目的

本技能统一解释“覆盖义务台账（coverage obligation ledger）”从哪里来、ID 为什么稳定、
缺信息时为什么生成 `pending_info` 而不是静默跳过。工具实现与代理理解必须以本技能
和 `coverage/catalog.yaml` 为准；代理只能读台账，不能编辑或反推台账。

## 核心概念

| 概念 | 定义 | 示例 |
|---|---|---|
| 覆盖项（coverage item） | 目录中的类型级定义，回答“这类东西要不要测” | 最小值外侧、非法状态迁移、他人资源越权 |
| 覆盖义务（coverage obligation） | 覆盖项在具体来源对象上的实例，是台账与门禁的最小单位 | `REQ-ORDER-001.amount` 的 `min_outside` |
| 台账（ledger） | 工具从来源 IR + 目录确定性生成的义务集合，含 summary 与 gaps | `coverage-obligation-ir.json` |
| 处置（disposition） | 义务当前状态，由工具根据链接与审批计算 | `uncovered`、`point_covered`、`covered`、`waived` |

## 稳定 ID

```text
COB-<FAMILY>-<hash12>
hash12 = sha256(typed_target_key | dimension_id | coverage_item)[:12]
```

`typed_target_key` 必须携带区分实例的判别字段，不能把它们压进 `target_field`：

```text
requirement:REQ-ORDER-001|field=amount
state:TM-ORDER-STATE|from=PAID|to=CANCELLED|event=CANCEL
permission:ROLE-CLERK|action=cancelOrder|owner=other
decision:TM-PRICING|rule=R-04|conditions=C1=T,C2=F
interface:IF-ORDER-API|operation=createOrder|response=400
data:ENTITY-ORDER|field=amount|constraint=min
```

硬规则：

1. ID 不含文档版本与章节；`source_refs` 中的版本只用于审计与过期判断。
2. 同一来源对象 + 维度 + 覆盖项只生成一次；生成顺序固定为
   family → target → dimension → item，保证复现。
3. 文档编辑不得导致全部义务 ID 漂移；来源身份用稳定 `document_id` 或路径，版本不参与。

## 目录结构

`coverage/catalog.yaml` 由四部分组成：

- `predicates`：谓词名 → 说明。未知谓词必须 fail closed，不能当作 false。
- `families[]`：覆盖族（requirement、functional、boundary、decision、state、
  permission、data、exception、interface、quality、security、time、i18n 等）。
- `families[].dimensions[]`：维度，声明 `technique`、`applies_when`、
  `coverage_items[]`、`required_evidence[]`、`risk_tiers`。
- `defaults`：默认证据字段、N/A 前置条件、豁免与 pending 的阻塞等级。

常用谓词：

| 谓词 | 为 true 的条件 |
|---|---|
| `always` | 所有目标 |
| `has_ordered_boundary` | 需求或接口参数存在 min/max/length/range |
| `has_condition_combinations` | 业务规则有 conditions，或存在 decision_table 模型 |
| `has_state_model` | 存在 state_transition 模型或 requirement.states |
| `has_roles` | 存在角色/权限声明或 role_permission 模型 |
| `has_data_entity` | 存在数据实体、字段约束或 data_relation 模型 |
| `has_interface_operation` | 存在 Interface IR operation |
| `has_exception_path` | `requirement.exceptions` 或 `rule.exceptions` 非空 |
| `has_temporal_field` | 存在日期/时间/到期/调度字段 |
| `has_locale_field` | 存在货币/语言/地区/文本长度敏感字段 |
| `has_file_field` | 存在上传/下载字段 |
| `has_event_contract` | 存在事件/消息/队列契约 |
| `has_nonfunctional` | `requirement.type = nonfunctional` |
| `has_security` | 存在认证/授权/敏感数据要求 |
| `has_history` | 经验库有适用缺陷模式 |

## 生成规则

对每个目标与维度按顺序执行：

1. 求值 `applies_when`；false 则跳过，不生成义务。
2. true 时只从**结构化事实**提取具体覆盖项实例；自由文本不参与生成。
3. 谓词为 true 但来源形状缺失时，生成 `pending_info` 义务（`*_MISSING`），
   不得静默生成 0 条义务。
4. 按目录 `risk_tiers` 裁剪：目标 tier 不需要的覆盖项不生成；裁剪只能被
   project/domain 规则或 `strategy-ir.coverage_targets` 升高。
5. 每个实例生成稳定 ID，并记录 `family`、`dimension_id`、`coverage_item`、
   `typed_target_key`、`source_refs`、`required_evidence`、`risk_tier`。

## 形状契约优先

谓词只看结构化形状：`has_security` 看 `security` 字段/角色模型，`has_temporal_field`
看 `temporal_fields`/时间类型字段，`has_ordered_boundary` 看 `field` + `min/max`。
**整族为 0 不等于不适用**。如果适用谓词为 true 但生成 0 条义务，工具会在台账写入
`diagnostics`（`FAMILY_ZERO_OBLIGATIONS`），G4 会阻塞。上游代理必须按
`runtime/prompts/requirement-analyzer.md` 与 `test-modeler.md` 的规范形状落结构化事实，
不要依赖自由文本推断。

## pending_info 语义

`pending_info` 表示“谓词适用，但来源信息不足，无法设计”。它不是 N/A，也不是豁免。

| 场景 | 生成 |
|---|---|
| 检测到性能需求但没有阈值 | `COB-NFR-PERF-THRESHOLD-MISSING` |
| 检测到重试语义但没有次数/退避 | `COB-EXC-RETRY-POLICY-MISSING` |
| 检测到时间字段但没有时区 | `COB-TIME-TZ-MISSING` |
| 有结构化因子但缺 `parameter_model` | `PARAM-MODEL-MISSING` |
| 谓词适用但 Interface IR / Test Model IR 缺失 | `*_MISSING` |

来源状态与计入规则：

| 来源状态 | 生成义务 | 计入 L1/L2 分母 | 处置 |
|---|---|---|---|
| `active` | 生成 | 是 | 正常 |
| `pending_confirmation` | 生成 `pending_info` 义务 | 是（按未覆盖） | HIGH/CRITICAL 阻塞；MEDIUM/LOW 记残余风险 |
| `deprecated` | 不生成 | 否 | 写入 `exclusions[]`，必须有理由与来源 |
| 缺模型但谓词适用 | 生成 `*_MISSING` 义务 | 是 | 按 Tier 规则处置 |

禁止：删除来源对象来降低分母；把 `pending_info` 丢掉；把“环境不支持”写成 N/A
而不升级为 pending、waiver 或 blocker。

## 处置与证据

| 处置 | 含义 | 谁能写 |
|---|---|---|
| `uncovered` | 未处置 | 工具计算 |
| `point_covered` | 有测试点和点级证据，尚无用例 | 工具根据链接计算 |
| `covered` | 有测试点和用例，证据匹配 `required_evidence` | 工具根据链接计算 |
| `pending` | 信息不足，附问题与责任人 | 代理提议 |
| `not_applicable_proposed` | 提议不适用，附理由 | 代理提议 |
| `not_applicable` | 确认不适用 | 代理提议 + 评审员确认（HIGH/CRITICAL 需 waiver） |
| `waived` | 人工批准的风险接受 | 人工 CLI |
| `stale` | 来源变更后旧证据失效 | 工具计算 |

证据匹配方式：

| match | 语义 |
|---|---|
| `present` | 字段存在且非空（自由文本证据） |
| `equals` | 值等于生成器推导的期望值 |
| `enum` | 值属于允许集合 |
| `regex` | 匹配模式 |
| `non_empty` | 数组或字符串非空 |

可推导期望值的 family（boundary/state/permission/decision/interface/data）
必须用 `equals`/`enum`；不能只“填了字段”。

## 代理使用清单

- [ ] 我读取的是工具生成的台账，而不是自己重算或反推台账。
- [ ] 每个测试点/用例都引用了台账中真实存在的 `obligation_id`。
- [ ] `coverage_evidence` 按 `obligation_id` 逐条列出，没有用一个宽泛对象代表多条义务。
- [ ] 可推导 family 使用 `equals`/`enum`，自由文本 family 使用 `present`/`non_empty`。
- [ ] N/A 写了 `rationale` 和 `source_refs`；HIGH/CRITICAL 没有擅自写 N/A。
- [ ] 信息不足时提议 `pending` 并写清问题、责任人和来源，而不是猜阈值。
- [ ] 没有编辑台账、没有自行生成 `COB-*` ID、没有自报覆盖率。

## 反例

- 看到 `has_state_model` 为 true，却没有状态模型实例，于是生成 0 条义务 → 必须生成 `*_MISSING` 的 `pending_info`。
- 为了少测几条，把 `deprecated` 需求直接删掉且不写 `exclusions[]` → 分母作弊。
- 一个用例写“覆盖订单创建相关义务”，但没有逐条 `coverage_evidence` → 证据不成立。
- 把 `pending_info` 当作 `not_applicable` 直接关闭 → 信息缺口被掩盖。
