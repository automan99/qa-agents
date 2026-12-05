# 测试覆盖与用例质量定义 —— 设计

日期：2026-12-04
状态：待评审的设计
范围：为 ATD（oystercatcher）建立 L1–L4 测试覆盖口径、覆盖义务台账、ISTQB 九项用例质量标准、风险分层出闸矩阵，并落到现有 schema / rules / gates / skills / prompts。

## 1. 意图

现状的覆盖率只证明“每条需求至少被一个测试点碰过”。如果一个状态迁移、角色越权、并发冲突或非法输入根本没人想到，覆盖率仍然是 100%，遗漏是隐形的。

本设计把“测试设计完整性”从**依赖模型自觉**改造成**可枚举、可判定、可审计**的机制：

1. 用受治理的覆盖项目录（coverage catalog），从需求、业务规则、接口、测试模型确定性地生成**覆盖义务（coverage obligation）**。
2. 每条义务只有合法处置：`covered` / `not_applicable` / `pending` / `waived`；沉默即阻塞。
3. 测试点和测试用例必须引用义务 ID 并给出匹配证据；工具平面负责计算，代理不能自证。
4. 独立评审员从来源独立再推导一遍义务，与设计侧台账做差集（双推导）。
5. 用例质量按 ISO/IEC/IEEE 29119-3 字段 + ISTQB CTAL-TA 九项标准定义，机器可检查项进规则，判断性项进评审清单。

对外可声明的口径是：**“零遗漏” = 每条由治理目录生成的覆盖义务都有处置；不是“绝对零缺陷”。**

## 2. 目标

1. 建立 L1 需求覆盖、L2 覆盖项覆盖、L3 风险覆盖、L4 数据/组合覆盖四层定义与公式。
2. 新增确定性覆盖义务生成器与台账，稳定 ID 支持增量变更。
3. 测试点/用例 schema 升级到 v2，补齐 ISO 29119-3 字段与义务证据字段。
4. 新增规则族：覆盖义务、用例质量、风险覆盖、治理；强制规则不可被禁用或降级。
5. 门禁 G1–G5 按义务处置与风险分层判定；HIGH/CRITICAL 的 N/A 必须人工豁免。
6. 独立评审增加“遗漏狩猎（omission hunt）”第一遍，评审员产生的义务必须被处置。
7. 评估与黄金语料覆盖义务数量、处置完整度、九项质量标准的机器可检查项。
8. 旧运行可通过 legacy profile 继续校验；新运行默认 v2。

## 3. 非目标

- 不生成或执行测试代码。
- 不做代码级结构覆盖（L5：语句/分支/条件/MC-DC）；设计期无代码，明确不承诺。
- 不在 v1 做变异测试（L6）；用黄金语料 + 独立评审作为有效性代理。
- 不替代现有可追溯性、生命周期、规则分层、审计日志。
- 不自动批准豁免；HIGH/CRITICAL 的 N/A 必须由人批准。
- 不做多租户/云端权限体系。

## 4. 反目标（即使做出来也算失败）

- 台账由测试点/用例反推生成（循环论证，覆盖率永远接近 100%）。
- 代理可以静默跳过义务，或把“想不出来”写成 N/A 而不给理由。
- 覆盖率被重复用例、近似重复意图或空泛预期结果灌水。
- 评审员直接看设计侧台账并附和，没有独立推导。
- 强制规则可以通过 `enabled: false` 或 project/user 作用域降级。
- 为了让门禁通过，把未定义的阈值/边界值编造成已确认事实。
- 新增字段只是“填了就算”，没有机器校验或证据引用。
- 旧运行被新规则误伤，且没有迁移路径。

## 5. 已确认的产品决策

来自与需求方的讨论：

1. 覆盖口径对齐 **ISO/IEC/IEEE 29119-4** 的 coverage item，以及 **ISTQB CTFL v4.0 / CTAL-TA v4.0** 的覆盖项与用例质量标准。
2. 质量属性维度对齐 **ISO/IEC/IEEE 25010:2023** 九大特性；安全维度对齐 **OWASP WSTG** 的分类子集。
3. 采用 L1–L4；L5 设计期不做；L6 用黄金集与独立评审代理。
4. “零遗漏”定义为“治理目录生成的义务全部有处置”，不是绝对零缺陷。
5. 独立评审采用双推导：评审员先独立产生义务，再做证据评审。
6. 工具平面继续独占 ID、覆盖率、门禁、生命周期与台账；代理只写草稿与证据。
7. 新规则默认 mandatory；按 schema version 与风险分层生效；旧运行走 legacy profile。
8. HIGH/CRITICAL 的 N/A 豁免必须人工批准并留痕；MEDIUM/LOW 的 N/A 由评审员确认，附理由。

## 6. 核心概念与定义

### 6.1 覆盖项（coverage item）

覆盖项目录中的**类型级**定义，例如“最小值外侧”“非法状态迁移”“角色对他人资源的越权操作”。它回答“这一类东西要不要测”。

### 6.2 覆盖义务（coverage obligation）

覆盖项在**具体来源对象**上的实例，例如：

- `REQ-ORDER-001.amount` 的 `min_outside`；
- `TM-ORDER-STATE` 中 `PAID + CANCEL` 的非法迁移；
- `IF-ORDER-API.createOrder` 的 `400` 响应；
- `ROLE-CLERK × ACTION-cancelOrder × ownership=other` 的拒绝路径。

义务是台账的最小单位，也是门禁判定单位。ID 必须稳定、可重复生成：

```text
COB-<FAMILY>-<hash12>
hash12 = sha256(typed_target_key | dimension_id | coverage_item)[:12]

typed_target_key 示例：
  requirement:REQ-ORDER-001|field=amount
  state:TM-ORDER-STATE|from=PAID|to=CANCELLED|event=CANCEL
  permission:ROLE-CLERK|action=cancelOrder|owner=other
  decision:TM-PRICING|rule=R-04|conditions=C1=T,C2=F
  interface:IF-ORDER-API|operation=createOrder|response=400
  data:ENTITY-ORDER|field=amount|constraint=min
```

两条硬规则：

1. **`typed_target_key` 必须携带区分实例的判别字段**（state/event、role/action/owner、decision 条件向量、response 状态码等），不能压进 `target_field` 或 `coverage_item` 里。
2. **ID 不含文档版本与章节**。`source_refs` 里的 document version/section 只用于审计与过期判断；文档编辑不得导致全部义务 ID 漂移。来源文档身份用稳定的 `document_id`（或路径）参与 ID，版本不参与。

### 6.3 处置（disposition）

| 处置 | 含义 | 谁能写 | 门禁条件 |
|---|---|---|---|
| `point_covered` | 有测试点 + 点级证据，但还没有用例 | 工具平面根据链接计算 | 满足 G3；不满足 G4 |
| `not_applicable_proposed` | 代理提议不适用，附理由，待评审/审批 | 代理 | 不满足 G4，直到确认/豁免 |
| `covered` | 有测试点 + 测试用例，且证据字段匹配 `required_evidence` | 工具平面根据链接计算 | 必须有 case 级证据 |
| `not_applicable` | 该义务对目标不适用，附理由 | 代理提议 + 评审员确认 | LOW/MEDIUM；HIGH/CRITICAL 需 waiver |
| `pending` | 来源信息不足，无法设计，附问题与责任人 | 代理提议 | CRITICAL/HIGH 阻塞；MEDIUM/LOW 记残余风险 |
| `waived` | 人批准的不适用/暂不覆盖，附批准人、理由、到期 | 人工 CLI 批准 | 必须验签且在有效期内 |
| `uncovered` | 未处置 | 工具计算 | 阻塞 |
| `stale` | 来源变更后旧证据失效，需重新验证 | 工具在变更流水线计算 | 阻塞 |

状态机按阶段推进：

```text
uncovered → point_covered（G3 后）→ covered（G4 后）
uncovered/point_covered/covered → stale（来源变更）→ 重新验证
uncovered → pending / not_applicable_proposed → not_applicable / waived
```

G3 只要求 `point_covered`（或 pending/N/A 提议）；G4 才要求 `covered`。L2 指标同时报告“点级覆盖”和“用例级覆盖”，避免用阶段差异刷数字。

#### 6.3.1 Waiver 收紧规则

`waived` 不是“点一下放过”，而是一份受控的风险接受记录。只有同时满足以下条件才合法：

1. **适用前提**：义务确实适用；用于 HIGH/CRITICAL 的 N/A，或 HIGH/CRITICAL 的 pending 升级。LOW/MEDIUM 的 N/A 仍走评审员确认，不强制 waiver。
2. **必填字段**：
   - `waiver_id`、`obligation_id`、`risk_level`；
   - `reason_code`：`environment_unavailable` / `tooling_gap` / `cost_benefit` / `legacy_constraint` / `external_dependency` / `other`；
   - `rationale`：为什么这次不覆盖；
   - `residual_risk`：不覆盖可能导致什么；
   - `residual_risk_owner`：具名责任人或岗位；
   - `compensating_verification[]`：至少 1 条补偿性验证，类型为 `contract_test` / `monitoring_alert` / `manual_verification` / `staged_rollout` / `rollback_plan`，每条带 `description` 与 `evidence_ref` 或 `schedule`；
   - `remediation_plan`：消除该豁免的计划，含 `target_date`；
   - `approved_by[]`：HIGH 至少 1 人，CRITICAL 至少 2 人；其中至少 1 人必须是 QA/发布负责人；
   - `approved_at`、`expires_at`、`ledger_digest`、`signature`。
3. **职责分离**：
   - 批准人不能是提出该义务/用例的设计者；
   - 批准人不能同时是 `residual_risk_owner`；
   - CRITICAL 的第二批准人不能与第一批准人相同。
4. **有效期**：HIGH 默认 30 天，CRITICAL 默认 14 天，MEDIUM/LOW 默认 90 天；可项目配置但只能缩短。
5. **自动失效**：
   - `ledger_digest` 与当前台账不一致 → 失效；
   - 来源变更导致义务 `stale` → 失效；
   - 超过 `expires_at` → 失效；
   - 被 `revoked` / `superseded` → 失效。
6. **安全/合规特别规则**：`security`、`safety`、资金/合规相关的 CRITICAL 义务，waiver 必须包含安全/合规负责人作为第二批准人；不得自动续期。
7. **发布签核**：存在任何 CRITICAL waiver 时，G5 需要发布负责人的显式签核，并把残余风险与补偿性验证写进发布报告。
8. **计数方式**：`waived` 不计入 `obligation_evidence_coverage` 的分子，也不从分母中“消失”；单独报告 waiver 数量、等级、剩余天数、补偿性验证完成情况。

禁止：

- 代理直接写 waiver；
- 用一个 waiver 覆盖多条义务；
- 无补偿性验证的“裸豁免”；
- 用 waiver 替代 pending（信息不足必须走 pending，由业务补齐）；
- 自动续期。

一般处置禁令（不限于 waiver）：

- 代理直接把义务写成 N/A 而不给理由；
- 把“无法执行/环境不支持”当作 N/A 而不升级为 pending、waiver 或 blocker；
- 用一个宽泛用例“覆盖”大量义务但没有逐条证据。

### 6.4 覆盖义务台账（ledger）

新增产物 `coverage-obligation-ir.json`，由工具平面生成和维护，代理只读。台账包含：

- `obligations[]`：全部义务、风险等级、来源、所需证据、当前处置、关联测试点/用例；
- `summary`：按 family / risk tier / disposition 的计数；
- `gaps`：未处置、证据不足、待确认、待豁免的清单；
- `catalog_version`、`generator_version`、`source_artifact_hashes`。

台账**不允许**由测试点/用例反推生成；它只从来源 IR + 目录生成。测试点/用例通过 ID 反向关联。

### 6.5 覆盖分层与公式

| 层 | 名称 | 定义 | 公式 |
|---|---|---|---|
| L1 | 需求/测试依据覆盖 | 需求与验收标准是否被测试条件/用例引用 | `covered_requirements / total_requirements` |
| L2 | 覆盖项覆盖 | 目录生成的义务是否有证据 | `covered_obligations / applicable_obligations` |
| L3 | 风险覆盖 | 每条产品风险是否有测试证据或批准豁免 | `covered_risks / total_risks`（按等级加权） |
| L4 | 数据/组合覆盖 | 选定强度的参数元组是否被覆盖 | `covered_tuples / selected_tuples` |

同时报告三个 L2 指标，避免“N/A 灌水”与“阶段灌水”：

- `obligation_disposition_completeness = (point_covered + covered + not_applicable + pending + waived) / total`
  衡量“没有沉默遗漏”。
- `point_obligation_coverage = (point_covered + covered) / (total - not_applicable - waived)`
  G3 的点级覆盖。
- `obligation_evidence_coverage = covered / (total - not_applicable - waived)`
  G4 的用例级证据覆盖。

`waived` 不从报告中消失：单独报告 waiver 数量、等级、剩余天数、补偿性验证完成情况；`waived` 永远不算 `covered`。

风险加权 L3：

```text
risk_coverage = Σ(level_weight × covered) / Σ(level_weight × total)
CRITICAL=4, HIGH=3, MEDIUM=2, LOW=1
```

明确声明：覆盖是“测试依据被走了多少”的彻底性度量，不是正确性证明；100% 覆盖不等于 0 缺陷。

### 6.6 风险分层

| Tier | 来源映射 | 默认要求 |
|---|---|---|
| `CRITICAL` | 策略 risk_level=CRITICAL；P0 需求；Risk IR=CRITICAL；安全/资金/合规关键路径 | 全部核心覆盖项 + 非法迁移 + 3-value BVA + 全权限矩阵；N/A 必须人工 waiver；不允许 pending |
| `HIGH` | 策略 HIGH；P1 需求；Risk IR=HIGH | 全部核心覆盖项 + 非法迁移 + 全决策规则；N/A 必须人工 waiver；不允许 pending |
| `MEDIUM` | 策略 MEDIUM；P2 需求；Risk IR=MEDIUM | 有效分区 + 边界 + 代表性无效；N/A 评审确认；pending 记残余风险 |
| `LOW` | 策略 LOW；P3 需求；Risk IR=LOW | 代表性覆盖；N/A 评审确认；pending 记残余风险 |

Tier 取 `max(strategy.risk_level, requirement.priority 映射, risk_ir.level, interface_criticality)`；project/domain 规则只能升高，不能降低全局最低要求。

**Tier 的冻结与升级：**

1. A4.5 生成初始台账时，Tier = `max(strategy.risk_level, requirement.priority 映射, interface_criticality)`；此时 Risk IR 尚不存在。
2. A7 产出 Risk IR 后，工具合并风险义务；若 `risk_ir.level` 高于当前 Tier，工具**抬升 Tier 并重新生成受影响义务**，标记新增义务为 `uncovered`，进入 A5.5 调和。
3. A8 评审员产生的义务同样进入 A5.5；若需要新的测试点（而不只是用例），修复目标回到 A5，否则到 A6。
4. Tier 只能升不能降；降级需要人工修订策略或风险，并记录审计事件。
5. 为避免无限循环，风险/评审员触发的重生成最多 1 轮，随后进入既有 `repair_loop`（最多 2 轮）。仍未处置的义务按当前 Tier 的门禁规则阻塞。

## 7. 架构

### 7.1 数据流

```text
Requirement IR + Business Rule IR + Interface IR + Test Model IR + Method Selection
        │
        ▼
A4.5 [coverage.py: obligation generator]  ← coverage/catalog.yaml
        │  初始台账：Tier = max(strategy, requirement.priority, interface)
        ▼
coverage-obligation-ir.json（工具拥有，只读台账）
        │
        ├── A5 test-point-designer → test-point-ir.json（obligation IDs + evidence）
        ├── A5 dispositions       → coverage-disposition-ir.json（N/A/pending 提议）
        ├── A7 risk-explorer      → risk-ir.json（风险义务；可抬升 Tier）
        │        └── 工具合并风险义务；必要时重生成受影响义务
        ├── A5.5 obligation reconciliation（工具节点：合并风险/评审员义务，计算 gaps）
        ├── A8 reviewer pass 1    → 独立目录 + 净化输入 → review-obligations.json
        │        └── 工具合并回台账 → 触发 A5/A6 修复
        ├── A8 reviewer pass 2    → review-report.json（证据 + 九项质量）
        ▼
[coverage.py: disposition resolver] → summary + gaps
        │
        ▼
G3 / G4 / G5 门禁
```

评审员独立性由工具强制执行，而不是只靠提示词：A8 第一遍只拿到 `review-input/` 中经过允许列表净化的来源 IR、目录和风险；不包含 `test-point-ir.json`、`test-case-ir.json`、台账与处置提议。运行目录的路径防护与审计事件记录读取范围（见 §12 与 §15）。

### 7.2 新产物与 schema

| 产物 | 所有者 | 说明 | Schema |
|---|---|---|---|
| `coverage-obligation-ir.json` | 工具平面 | 台账；义务、处置、证据、summary、gaps | 新增 `coverage-obligation-ir.schema.json` |
| `coverage-disposition-ir.json` | A5 代理 | N/A/pending 提议；带理由与问题 | 新增 `coverage-disposition-ir.schema.json` |
| `coverage-waiver.json` | 人工 CLI | 豁免；批准人、时间、到期、理由、残余风险责任人、补偿性验证、HMAC | 新增 `coverage-waiver.schema.json` |
| `review-obligations.json` | A8 代理 | 评审员独立推导的义务 | 新增 `review-obligations.schema.json` |
| `test-point-ir.json` v2 | A5 代理 | 增加 `coverage_obligation_ids`、`coverage_evidence`、`dimension` | 升级现有 schema |
| `test-case-ir.json` v2 | A6 代理 | 增加 ISO 字段、义务证据、九项自检 | 升级现有 schema |
| `risk-ir.json` v2 | A7 代理 | 风险关联义务/覆盖证据 | 升级现有 schema |

### 7.3 工具平面组件

新增 `tools/atd/coverage.py`：

```text
load_catalog(path)                         # 校验目录；未知谓词 fail closed
freeze_tier(artifacts)                     # A4.5 初始 Tier（不含 Risk IR）
derive_obligations(artifacts, catalog)     # 确定性生成；稳定 ID
build_ledger(obligations, artifacts)       # 台账 + summary
merge_risk_obligations(ledger, risk_ir)    # A7 合并；必要时抬升 Tier 并重生成
merge_reviewer_obligations(ledger, review_obligations)
reconcile(ledger, points, cases)           # A5.5 计算 point_covered/covered/uncovered
resolve_dispositions(ledger, dispositions, waivers)
verify_evidence(obligation, evidence)      # 键存在 + 等式/枚举匹配
coverage_metrics(ledger)                   # L1–L4 + 点级/用例级 + 分族 + 风险加权
assign_obligations_to_modules(ledger)      # 供 A6 fan-out
sanitize_review_input(run_dir)             # 生成 review-input/ 允许列表副本
compute_intent_hash(case)                  # 工具计算，非代理自报
revalidate_on_change(ledger, change_ir)    # 变更后标记 stale
```

修改：

- `tools/atd/validate.py`：注册新 schema。
- `tools/atd/rules.py`：新增 validator 分发表；支持 `risk_tiers`、`schema_versions`、`severity`。
- `tools/atd/gate.py`：G1–G5 接入台账检查。
- `tools/atd/metrics.py`：新增 L2–L4 与九项质量指标。
- `tools/atd/cli.py`：新增 `derive-obligations`、`check-coverage`、`approve-waiver`、`review-obligations`。
- `tools/atd/modules.py`：按义务/模块分配，避免模块间重复或遗漏。
- `tools/atd/incremental_merge.py`：保留稳定义务 ID；变更后重置 `stale`。
- `orchestration/dag/first-design.yaml`：A4 与 A5 之间新增确定性节点 **A4.5 coverage-obligation-generation**（工具节点，非代理）。
- `orchestration/dag/change.yaml`：变更流水线增加义务重验证节点。

### 7.4 代理职责

| 阶段 | 代理 | 新增/变更职责 |
|---|---|---|
| A1 | requirement-analyzer | 输出结构化事实：`boundaries[]`、`roles[]`、`states[]`、`data_constraints[]`、`interfaces[]`、`temporal_fields[]`；缺失信息写成 ambiguity/pending，不猜 |
| A2 | experience-retriever | 把经验映射到义务/风险提示，不直接复制用例 |
| A3 | test-strategist | 声明各 family / risk tier 的 coverage targets；方法选择必须覆盖义务；N/A/pending 处置政策 |
| A4 | test-modeler | 状态×事件矩阵、决策表完整性、角色×动作×资源矩阵、数据关系、流程路径 |
| A4.5 | 工具平面 | 生成初始台账（Tier 不含 Risk IR）；不做语义判断 |
| A5 | test-point-designer | 逐条义务产出测试点 + 证据；无法设计的写 disposition；退出前无 `uncovered`（允许 `point_covered`/pending/N/A 提议） |
| A5.5 | 工具平面 | 合并风险/评审员义务，抬升 Tier，重算 gaps；决定修复目标是 A5 还是 A6 |
| A6 | module-case-designer | 逐条义务/测试点产出用例；ISO 字段 + 义务证据 + 九项自检 |
| A7 | risk-explorer | 每条风险关联需求/义务；风险覆盖义务进入台账；可触发 Tier 抬升 |
| A8 | independent-reviewer | 第一遍在净化输入上做遗漏狩猎（不读设计侧台账/测试点/用例）；第二遍证据与九项质量标准评审 |
| A9 | document-assembler | 渲染 L1–L4 覆盖报告、处置表、残余风险、豁免清单 |

### 7.5 确定性边界

工具平面独占：

- 义务 ID、排序、去重；
- 台账生成与处置解析；
- L1–L4 覆盖率计算；
- 门禁结论；
- waiver 验签与到期判断。

代理负责：

- 对来源的解释与测试点/用例内容；
- 证据文本与 N/A/pending 理由；
- 评审员的独立遗漏发现。

代理不能直接编辑台账；台账永远由工具从来源重新生成/解析。

## 8. 覆盖项目录设计

### 8.1 目录结构

新增 `coverage/catalog.yaml`：

```yaml
catalog_version: "1.0.0"
defaults:
  required_evidence_fields: [test_point_id, expected_result]
  not_applicable_requires: [rationale, source_refs]
  waiver_requires_human_approval_at: [CRITICAL, HIGH]
  pending_blocks_at: [CRITICAL, HIGH]

predicates:
  # 谓词名 → 说明；实现位于 coverage.py，未知谓词 fail closed
  has_ordered_boundary: "需求或接口参数存在 min/max/length/range"
  has_condition_combinations: "业务规则有 conditions，或存在 decision_table 模型"
  has_state_model: "存在 state_transition 模型或 requirement.states"
  has_roles: "存在角色/权限声明或 role_permission 模型"
  has_data_entity: "存在数据实体、字段约束或 data_relation 模型"
  has_interface_operation: "存在 Interface IR operation"
  has_exception_path: "requirement.exceptions 或 rule.exceptions 非空"
  has_temporal_field: "存在日期/时间/到期/调度字段"
  has_locale_field: "存在货币/语言/地区/文本长度敏感字段"
  has_file_field: "存在上传/下载字段"
  has_event_contract: "存在事件/消息/队列契约"
  has_nonfunctional: "requirement.type=nonfunctional"
  has_security: "存在认证/授权/敏感数据要求"
  has_history: "经验库有适用缺陷模式"
  always: "所有目标"

families:
  - id: boundary
    dimensions:
      - id: BVA
        technique: boundary-value
        applies_when: has_ordered_boundary
        coverage_items:
          - {id: min, label: 最小值}
          - {id: min_inside, label: 最小值内侧}
          - {id: min_outside, label: 最小值外侧}
          - {id: max, label: 最大值}
          - {id: max_inside, label: 最大值内侧}
          - {id: max_outside, label: 最大值外侧}
        required_evidence: [boundary_field, boundary_value, expected_outcome]
        risk_tiers:
          CRITICAL: all
          HIGH: all
          MEDIUM: [min, max, min_outside, max_outside]
          LOW: [min, max]
```

目录只描述“类型/覆盖项/证据/适用谓词”；具体值和来源引用由生成器从 IR 读取。

### 8.2 生成规则

对每个目标与维度：

1. 求值 `applies_when`；false 则跳过。
2. true 时，从来源提取具体覆盖项实例；能提取多少生成多少。
3. **谓词为 true 但来源缺信息**时，生成 `pending_info` 义务，而不是静默跳过。例如：
   - 检测到性能需求但没有阈值 → `COB-NFR-PERF-THRESHOLD-MISSING`，问题写入 disposition；
   - 检测到重试语义但没有次数/退避 → `COB-EXC-RETRY-POLICY-MISSING`；
   - 检测到时间字段但没有时区 → `COB-TIME-TZ-MISSING`。
4. 每个实例生成稳定 ID；同一来源对象 + 维度 + 覆盖项只生成一次。
5. 生成顺序固定（family、target、dimension、item），保证可复现。

### 8.3 v1 覆盖族与维度

| Family | 维度（coverage dimensions） | 典型覆盖项 | 所需证据 |
|---|---|---|---|
| `requirement` | REQ、AC | 每条需求、每条验收标准 | requirement_id、test_point_id |
| `functional` | EP-VALID、EP-INVALID、RULE | 有效分区、无效分区、业务规则 | input_partition、expected_outcome |
| `boundary` | BVA、LENGTH、COLLECTION、DECIMAL | 最小/最大/内外侧、长度、空/单/最大/最大+1、精度 | boundary_field、boundary_value、expected_outcome |
| `decision` | RULE、ACTION、IMPOSSIBLE、CONFLICT | 每条规则、每个动作、不可达组合、冲突/重叠 | condition_values、expected_action |
| `state` | STATE、TRANS-VALID、TRANS-INVALID、TRANS-PAIR、GUARD、SIDE-EFFECT、TERMINAL、ROUND-TRIP | 全部状态、合法迁移、非法迁移、迁移对、守卫边界、副作用、终态、回环 | from_state、event、to_state、expected_effect |
| `permission` | ALLOW、DENY、OWNERSHIP、ESCALATION、UNAUTHENTICATED、CROSS-TENANT | 角色×动作允许/拒绝、本人/他人资源、提权、未认证、跨租户 | role、action、resource_owner、expected_result |
| `data` | CRUD、REQUIRED、UNIQUE、REFERENTIAL、CONSISTENCY、IDEMPOTENCY、TRANSACTION、ROLLBACK、MIGRATION、RETENTION、SOFT-DELETE、AUDIT | 每实体 CRUD、必填、唯一、引用、聚合一致、幂等、原子性、回滚、迁移、保留/清除、软删、审计 | entity、operation、constraint、expected_state |
| `exception` | NULL、FORMAT、TYPE、RANGE、TIMEOUT、NETWORK、RETRY、PARTIAL、CONCURRENCY、RESOURCE、RECOVERY、CANCEL、DEPENDENCY | 空值/缺失、格式/类型、越界、超时、断网、重试、部分成功、并发、资源耗尽、恢复、取消、依赖失败 | invalid_input/failure_mode、expected_error/recovery |
| `interface` | OP、PARAM-REQUIRED、PARAM-OPTIONAL、ENUM、FORMAT、BOUNDARY、BODY、STATUS-2XX、STATUS-4XX、STATUS-5XX、ERROR-BODY、AUTHN、AUTHZ、CONTENT-TYPE、IDEMPOTENCY、PAGINATION、SORT-FILTER、VERSION、RATE-LIMIT | 每 operation、每参数、枚举、格式、边界、请求体、各状态码、错误体、认证、授权、内容类型、幂等键、分页、排序过滤、版本、限流 | operation_id、request、expected_status、expected_schema |
| `quality` | PERF、RELIABILITY、SECURITY、COMPATIBILITY、INTERACTION、MAINTAINABILITY、FLEXIBILITY、SAFETY、OBSERVABILITY | 性能阈值、可用性、安全、兼容矩阵、交互/无障碍、配置/运维、扩展、安全、日志/指标/追踪 | threshold/matrix/signal、expected_outcome |
| `security` | AUTHN、AUTHZ、SESSION、INPUT、BUSINESS-LOGIC、ERROR-LEAK、CRYPTO、CLIENT | OWASP WSTG 子集：认证、授权、会话、注入/输入、业务逻辑滥用、错误泄露、弱加密、客户端 | threat_scenario、control、expected_result |
| `time` | TZ、DST、LEAP、MONTH-END、EXPIRY、SCHEDULE、CLOCK-SKEW | 时区、夏令时、闰年、月末、到期、调度、时钟偏移 | time_context、expected_outcome |
| `i18n` | UNICODE、RTL、LOCALE-FORMAT、CURRENCY、TEXT-LENGTH、COLLATION | Unicode、RTL、地区格式、货币、文本膨胀、排序 | locale、input、expected_outcome |
| `file` | TYPE、SIZE、COUNT、NAME、CONTENT、STORAGE-FAILURE | 文件类型、大小、数量、文件名、内容、存储失败 | file_spec、expected_result |
| `event` | ORDER、DUPLICATE、DELAY、DLQ、SCHEMA-EVOLUTION、REPLAY | 顺序、重复、延迟、死信、schema 演进、重放 | event_contract、expected_effect |
| `integration` | CONTRACT、TIMEOUT、ERROR-MAPPING、FALLBACK、ENV-DIFF | 第三方契约、超时、错误映射、降级、环境差异 | dependency、expected_outcome |
| `reviewer` | REVERSE、ADVERSARIAL、DESTRUCTIVE、CONTINUOUS、CROSS-MODULE、HISTORICAL | 逆向、对抗、破坏、连续操作、跨模块、历史缺陷 | scenario、expected_outcome、source_refs |

v1 至少实现 `requirement`、`functional`、`boundary`、`decision`、`state`、`permission`、`data`、`exception`、`interface`、`quality`、`security`、`time`、`i18n` 十三个族；`file`、`event`、`integration`、`reviewer` 可按谓词与项目规则逐步启用。

### 8.4 风险分层裁剪

目录的 `risk_tiers` 定义每个覆盖项在哪些 tier 必须有；生成器按目标的 tier 裁剪。裁剪只能由全局目录与 project/domain 规则**升高**，不能降低全局最低要求。`strategy-ir.coverage_targets` 可以声明更严格目标（例如 MEDIUM 也要 pairwise），但不能低于目录最低要求。

### 8.5 结构化事实的权威形状（A1/A4）

生成器只读结构化事实；自由文本不参与义务生成。v2 新增/收紧以下可选字段，当对应谓词为 true 时**必须**提供，否则生成 `pending_info` 义务：

**Requirement IR v2**

```json
{
  "boundaries": [{
    "id": "BND-AMOUNT",
    "field": "amount",
    "value_type": "decimal",
    "min": 0.01,
    "max": 100000,
    "inclusive_min": true,
    "inclusive_max": true,
    "precision": 2,
    "unit": "CNY"
  }],
  "roles": [{
    "id": "ROLE-CLERK",
    "name": "客服",
    "actions": ["view", "cancel"],
    "resources": ["order"]
  }],
  "states": [{"id": "STATE-PAID", "name": "已支付"}],
  "data_constraints": [{
    "id": "DC-ORDER-UNIQUE",
    "entity": "order",
    "field": "order_no",
    "constraint": "unique"
  }],
  "interfaces": [{
    "operation_id": "IF-ORDER-API.createOrder",
    "method": "POST",
    "path": "/orders"
  }],
  "temporal_fields": [{
    "field": "expire_at",
    "format": "ISO-8601",
    "timezone": "source_defined"
  }]
}
```

**Test Model IR v2**

```json
{
  "models": [{
    "id": "TM-ORDER-STATE",
    "type": "state_transition",
    "states": ["CREATED", "PAID", "CANCELLED", "CLOSED"],
    "transitions": [{
      "id": "TR-04",
      "from_state": "PAID",
      "event": "CANCEL",
      "guard": "role=CLERK",
      "to_state": "CANCELLED",
      "side_effects": ["refund"]
    }]
  }, {
    "id": "TM-ROLE-MATRIX",
    "type": "role_permission",
    "roles": ["ADMIN", "CLERK", "CUSTOMER"],
    "permissions": [{
      "role": "CLERK",
      "action": "cancelOrder",
      "resource": "order",
      "ownership": "own|other",
      "effect": "allow|deny"
    }]
  }, {
    "id": "TM-PRICING",
    "type": "decision_table",
    "conditions": [{"name": "vip", "values": [true, false]}],
    "rules": [{
      "id": "R-04",
      "when": {"vip": true},
      "actions": ["discount=0.1"]
    }]
  }, {
    "id": "TM-PARAMS",
    "type": "parameter_model",
    "parameters": [
      {"name": "channel", "levels": ["web", "app", "api"]},
      {"name": "currency", "levels": ["CNY", "USD"]}
    ],
    "constraints": [{"if": {"channel": "web"}, "then": {"currency": "CNY"}}],
    "strength": 2
  }]
}
```

规则：

- v2 运行中，谓词为 true 但形状缺失 → `pending_info` 义务（`*_SHAPE_MISSING`），不得静默生成 0 条。
- P0/P1 且 HIGH/CRITICAL 的缺失 → G1/G2 阻塞；MEDIUM/LOW 记残余风险。
- legacy 运行保留自由文本解析；解析不出具体实例时同样生成 `pending_info`，不伪造。

### 8.6 来源状态与计入规则

| 来源状态 | 生成义务 | L1/L2 分母 | 处置 |
|---|---|---|---|
| `active` | 生成 | 计入 | 正常 |
| `pending_confirmation` | 生成 `pending_info` 义务 | 计入（按未覆盖） | HIGH/CRITICAL 阻塞；MEDIUM/LOW 记残余风险 |
| `deprecated` | 不生成 | 不计入 | 报告列为 `excluded_deprecated`，需有理由引用 |
| 缺少 Interface IR / Test Model IR 但谓词适用 | 生成 `*_MISSING` 义务 | 计入 | 按 Tier 规则处置 |

业务规则（Business Rule IR）使用同一张表。`deprecated` 的排除必须写入台账 `exclusions[]`，包含 `target_id`、`reason`、`source_ref`，防止“悄悄删除需求来降低分母”。

### 8.7 L4 参数模型与元组覆盖

L4 在 v1 的作用范围：

1. **来源**：Interface IR 的参数（required/optional/enum/type/边界）+ Requirement IR 的结构化输入约束 + Test Model IR 的 `parameter_model`。
2. **生成**：
   - 2 个因子：枚举全部有效组合（受 constraints 约束）；
   - ≥3 个因子：默认 pairwise；CRITICAL 可按策略升到 3-wise；
   - 有因子但无 `parameter_model` → `pending_info` 义务 `PARAM-MODEL-MISSING`（HIGH/CRITICAL 阻塞）。
3. **covered tuple 定义**：测试用例的 `test_data` 必须把元组中每个因子绑定到精确 level，且该元组满足 constraints；部分绑定不算覆盖。
4. **指标**：`tuple_coverage = covered_tuples / selected_tuples`，按 strength 与 risk tier 分列报告。
5. **禁止**：用“一个用例覆盖多个元组”但没有逐元组绑定证据；工具只能从 `test_data` 解析绑定。

## 9. 测试用例质量标准

### 9.1 ISO/IEC/IEEE 29119-3 字段映射

| ISO 29119-3 字段 | 现有 schema | v2 处理 |
|---|---|---|
| Identifier | `case_id` | 保留 |
| Objective | 无 | 新增 `objective`（必填，非空） |
| Preconditions | `preconditions` | 保留，要求足以开始执行 |
| Inputs | `test_data` | 保留，要求具体值 |
| Steps | `steps` | 保留，要求可执行、有顺序 |
| Expected results | `expected_results` | 保留，要求可观察、可判定 |
| Postconditions | 无 | 新增 `postconditions`（必填，≥1；无状态变化写“无状态变化”） |
| Environment | 无 | 新增 `environment`（必填，≥1） |
| Traceability | `requirement_ids`、`rule_ids`、`test_point_ids`、`source_refs` | 增加 `coverage_obligation_ids` |
| Inter-case dependencies | 无 | 新增 `inter_case_dependencies`（可选） |
| Priority | `priority` | 保留；新增可选 `priority_rationale` |
| Pass/fail criteria | 无 | 新增 `pass_fail_criteria`（必填，≥1） |

### 9.2 ISTQB CTAL-TA v4.0 九项标准

| 标准 | 机器可检查 | 评审检查 |
|---|---|---|
| Correctness 正确性 | 每条 `expected_result` 关联 `coverage_obligation_id` 或 `source_ref`；同一用例无互相矛盾的预期 | 逐条对照来源，确认不是“看起来对” |
| Feasibility 可行性 | `preconditions`、`test_data`、`environment` 非空；引用的环境/数据存在 | 在目标环境可执行，权限/数据可得 |
| Necessity 必要性 | `intent_hash` 唯一；近似重复检测 | 每个用例有独立测试意图 |
| Understandability 可理解性 | 禁用模糊词表；步骤无未定义占位符 | 单一解释，执行者无需猜测 |
| Traceability 可追溯性 | 所有 ID 在台账/IR 中存在；`source_refs` 非空 | 关联到正确的需求/规则/义务 |
| Consistency 一致性 | 枚举、命名、格式符合 schema | 同项目术语/粒度一致 |
| Precision 精确性 | `test_data` 是具体值；预期结果含可观察字段 | “输入合适金额”这类必须打回 |
| Completeness 完整性 | 9.1 的字段齐全 | 执行所需信息齐全 |
| Conciseness 简洁性 | 步骤数超过阈值给出 warning | 无与目标无关的冗余步骤 |

### 9.3 v2 用例新增字段

```json
{
  "objective": "验证金额低于最小值时订单被拒绝",
  "coverage_obligation_ids": ["COB-BND-3f9a1c2e"],
  "coverage_evidence": [{
    "obligation_id": "COB-BND-3f9a1c2e",
    "boundary_field": "amount",
    "boundary_value": 0,
    "expected_outcome": "HTTP 400 + ERR-AMOUNT-MIN"
  }],
  "postconditions": ["订单未创建", "库存未扣减"],
  "environment": ["API v1", "隔离测试库"],
  "pass_fail_criteria": ["HTTP 400", "error_code=ERR-AMOUNT-MIN", "订单表无新增记录"],
  "inter_case_dependencies": [],
  "quality_self_check": {
    "correctness": {"status": "pass", "note": "预期结果关联 REQ-ORDER-001 与 BR-AMOUNT-001"},
    "feasibility": {"status": "pass", "note": "测试数据与权限已具备"},
    "necessity": {"status": "pass", "note": "唯一意图：min_outside"},
    "understandability": {"status": "pass", "note": "无模糊词"},
    "traceability": {"status": "pass", "note": "义务/需求/来源齐全"},
    "consistency": {"status": "pass", "note": "命名符合模块规范"},
    "precision": {"status": "pass", "note": "金额=0，错误码明确"},
    "completeness": {"status": "pass", "note": "ISO 字段齐全"},
    "conciseness": {"status": "pass", "note": "3 步"}
  }
}
```

#### 9.3.1 证据匹配语义

`required_evidence` 不是“字段名凑齐”，而是带匹配方式的证据规格：

```yaml
required_evidence:
  - {field: boundary_field, match: equals, source: target.field}
  - {field: boundary_value, match: equals, source: derived.min_outside}
  - {field: expected_outcome, match: non_empty}
```

匹配方式：

| match | 语义 | 适用 |
|---|---|---|
| `present` | 字段存在且非空 | 自由文本证据（安全、可用性、可观测性） |
| `equals` | 值等于生成器推导的期望值 | 边界值、状态、权限、决策、接口状态码 |
| `enum` | 值属于允许集合 | 状态、角色、HTTP 状态码、响应类型 |
| `regex` | 匹配模式 | 错误码、时间格式、字段格式 |
| `non_empty` | 数组/字符串非空 | 预期结果、副作用列表 |

- 可推导期望值的 family（boundary/state/permission/decision/interface/data）必须用 `equals`/`enum`；否则 G4 只能说明“填了”，不能说明“对了”。
- 自由文本 family 用 `present`/`non_empty` + 评审员判断，规则只保证字段存在。
- 一个用例可以覆盖多条义务；`coverage_evidence` 是**按 obligation_id 键控的列表**，每条义务独立匹配，不允许一个宽泛对象“代表”多条义务。

#### 9.3.2 意图唯一性

`intent_hash` 由工具平面计算，代理不能自报：

```text
intent_hash = sha256(canonical(
  requirement_ids, rule_ids, coverage_obligation_ids,
  normalized(test_data), normalized(expected_results)
))
```

- **精确重复**：`intent_hash` 相同 → blocker，`duplicate_rate_max: 0.0`。
- **近似重复**：对 `steps + expected_results` 的规范化 token 集合做 Jaccard 相似度；≥0.85 记为 warning，由评审员决定是否为重复，不自动判失败。
- 代理若提供 `intent_hash`，工具重新计算并拒绝不一致。
- 近似重复阈值写入 `evaluation/thresholds.json`，可按项目调整。

### 9.4 禁用词与反例

机器规则 `QA-CASE-103` 标记以下词，且同一 `test_data`/步骤中**没有具体值或引用**时视为失败：

```text
适当、合适、正常、若干、合理、有效数据、一些、等等、视情况、按需、
appropriate、suitable、valid data、some、etc.、as needed
```

反例：

- 步骤“输入合适的金额” → 违反 Precision。
- 预期结果“系统正常工作” → 违反 Correctness/Precision。
- 前置条件“环境已准备好” → 违反 Feasibility/Completeness。
- 一个用例声称覆盖 8 条义务但没有逐条证据 → 违反 Necessity/Traceability。

## 10. 风险分层出闸矩阵

| Tier | L1 | L2 | L3 | L4 | 处置要求 | 评审 |
|---|---|---|---|---|---|---|
| `CRITICAL` | 100% | 目录全部必需项，含非法迁移、不可达组合、3-value BVA、全权限矩阵 | 100% 风险义务 covered 或人工 waiver | pairwise + 高风险参数高阶组合 | 不允许 pending；N/A 必须人工 waiver | 独立评审 + 人工签署 |
| `HIGH` | 100% | 目录全部必需项，含非法迁移、全决策规则 | 100% covered 或人工 waiver | pairwise | 不允许 pending；N/A 必须人工 waiver | 独立评审 |
| `MEDIUM` | 100% | 有效分区 + 边界 + 代表性无效 | ≥90% covered，其余有文档 | 代表性 | N/A 评审确认；pending 记残余风险 | 独立评审 |
| `LOW` | 100% | 代表性 | 文档化 | 代表性 | N/A 评审确认；pending 记残余风险 | 评审或自动 |

矩阵的执行口径：

- L2 在 **G3 看点级覆盖**（`point_obligation_coverage`），在 **G4 看用例级证据覆盖**（`obligation_evidence_coverage`）；矩阵中的 L2 目标默认指 G4。
- L4 只在存在结构化因子时强制；有因子但缺 `parameter_model` 时生成 `pending_info` 义务，按 Tier 处置，不得静默跳过。
- Tier 在 A4.5 冻结；A7 Risk IR 可抬升 Tier，触发一轮重生成与 A5.5 调和（见 §6.6）。

默认阈值写入 `evaluation/thresholds.json`，可按项目规则升高，不能降低：

```json
{
  "obligation_disposition_completeness_min": 1.0,
  "critical_obligation_evidence_coverage_min": 1.0,
  "high_risk_coverage_min": 1.0,
  "case_quality_machine_checks_min": 1.0,
  "review_score_min": 90,
  "duplicate_rate_max": 0.0,
  "traceability_completeness_min": 1.0
}
```

## 11. 规则目录

### 11.1 新增规则

规则文件放在 `rules/global/`，按 family 分组；以下是 v1 清单（ID 可调整，语义固定）。

| Rule ID | 类型 | 名称 | validation |
|---|---|---|---|
| `QA-COV-101` | mandatory | 覆盖义务必须全部处置 | `obligation_all_dispositioned` |
| `QA-COV-102` | mandatory | covered 义务必须有匹配证据 | `covered_obligation_has_evidence` |
| `QA-COV-103` | mandatory | 风险义务必须闭环 | `risk_obligation_status_complete` |
| `QA-COV-104` | mandatory | 边界覆盖项完整 | `boundary_coverage_complete` |
| `QA-COV-105` | mandatory | 决策表规则完整 | `decision_rule_coverage_complete` |
| `QA-COV-106` | mandatory | 状态迁移完整（含非法） | `state_transition_coverage_complete` |
| `QA-COV-107` | mandatory | 权限矩阵完整 | `permission_matrix_coverage_complete` |
| `QA-COV-108` | mandatory | 数据生命周期完整 | `data_lifecycle_coverage_complete` |
| `QA-COV-109` | mandatory | 接口 operation 覆盖完整 | `interface_operation_coverage_complete` |
| `QA-COV-110` | mandatory | 异常路径覆盖完整 | `exception_coverage_complete` |
| `QA-COV-111` | mandatory (CRITICAL/HIGH) | 组合强度达标 | `combinatorial_strength_met` |
| `QA-COV-112` | mandatory | 无重复义务处置 | `no_duplicate_obligation_disposition` |
| `QA-COV-113` | mandatory | 高风险 pending 阻塞 | `pending_blocks_high_risk` |
| `QA-COV-114` | mandatory | N/A 豁免已批准 | `waiver_approved_for_na` |
| `QA-COV-115` | mandatory | 评审员义务已处置 | `reviewer_obligations_addressed` |
| `QA-COV-116` | mandatory | 策略声明覆盖目标 | `coverage_targets_declared` |
| `QA-CASE-101` | mandatory | ISO 29119-3 字段齐全 | `iso29119_fields_present` |
| `QA-CASE-102` | mandatory | objective 可追溯 | `objective_traceable` |
| `QA-CASE-103` | mandatory | 精确性：无无依据模糊词 | `precision_no_vague_terms` |
| `QA-CASE-104` | mandatory | 预期结果可判定 | `expected_results_verifiable` |
| `QA-CASE-105` | mandatory | 测试数据具体 | `test_data_specific` |
| `QA-CASE-106` | mandatory | 前置条件充分 | `preconditions_sufficient` |
| `QA-CASE-107` | mandatory | 环境字段齐全 | `environment_present` |
| `QA-CASE-108` | mandatory | 后置条件齐全 | `postconditions_present` |
| `QA-CASE-109` | mandatory | pass/fail 标准齐全 | `pass_fail_criteria_present` |
| `QA-CASE-110` | mandatory | 用例意图唯一 | `case_intent_unique` |
| `QA-CASE-111` | default | 用例简洁 | `case_conciseness` |
| `QA-CASE-112` | mandatory | 九项自检齐全 | `nine_criteria_self_check` |
| `QA-TRACE-101` | mandatory | 义务可追溯 | `obligation_traceability` |
| `QA-TRACE-102` | mandatory | 风险可追溯 | `risk_traceability` |
| `QA-TRACE-103` | mandatory | 覆盖证据带来源 | `coverage_evidence_source_refs` |
| `QA-GOV-001` | mandatory | 强制规则不可禁用 | `mandatory_rule_not_disabled` |
| `QA-GOV-002` | mandatory | 豁免签名有效 | `waiver_signature_valid` |
| `QA-GOV-003` | mandatory | schema profile 一致 | `schema_version_profile` |
| `QA-GOV-004` | mandatory | 豁免必须有残余风险责任人 | `waiver_requires_residual_owner` |
| `QA-GOV-005` | mandatory | 豁免必须有补偿性验证 | `waiver_requires_compensating_verification` |
| `QA-GOV-006` | mandatory | CRITICAL 豁免双人审批 | `critical_waiver_two_approvers` |
| `QA-GOV-007` | mandatory | 豁免未过期 | `waiver_not_expired` |
| `QA-GOV-008` | mandatory | 豁免与台账摘要一致 | `waiver_digest_matches` |
| `QA-GOV-009` | mandatory | 豁免职责分离 | `waiver_separation_of_duties` |

现有 `QA-COV-001`、`QA-CASE-001`、`QA-TRACE-001` 保留，作为最低基线；新规则在同一 `category` 下扩展。

### 11.2 规则引擎扩展

`tools/atd/rules.py` 增加：

- `VALIDATORS: dict[str, Callable[[dict, dict], list[str]]]` 分发表；未知 validation fail closed。
- 规则可选字段：`risk_tiers`、`schema_versions`、`severity`、`applies_when`（facts）。
- `select_rules` 已支持 `facts`；新增 facts：`schema_version_2`、`risk_tier_CRITICAL` 等。
- 强制规则被 `enabled: false` 时，`QA-GOV-001` 直接阻塞；不允许通过作用域覆盖降级（现有 `resolve_rule_conflicts` 已禁止覆盖 mandatory，保留）。
- 规则校验函数只读工具生成的台账，不读代理自报的覆盖率数字。

### 11.3 规则与门禁的关系

- G1/G2 检查“前置条件与策略声明”，不要求义务已覆盖。
- G3 检查“义务是否有点级处置”。
- G4 检查“义务是否有用例级证据 + 九项质量 + 风险闭环 + 评审员义务”。
- G5 检查“发布态封存、豁免有效、残留守恒”。

## 12. 门禁变更

### G1（需求质量）

新增：

- P0/P1 需求若缺少结构化字段（boundaries/roles/states/data_constraints/interfaces）且没有对应的 `pending_info` 义务 → blocker。
- 需求歧义、冲突、AI 推断等现有检查保留。
- 生成器只读 G1 后的 Requirement/Business Rule IR。

### G2（策略）

新增：

- `strategy-ir.coverage_targets` 必须声明各 family 与 risk tier 的目标；缺失 → blocker。
- 方法选择必须能覆盖台账中的 family；`inapplicable_methods` 必须有理由。
- N/A/pending 处置政策必须声明（谁批准、何时阻塞）。

### G3（测试点）

新增：

- 台账存在且 schema 有效；summary 计数与明细一致。
- 每条 `CRITICAL`/`HIGH` 义务在测试点级为 `point_covered` / `pending` / N/A 提议；`uncovered` → blocker。
- G3 不要求 `covered`（尚无用例）；`point_obligation_coverage` 必须达到矩阵的 G3 最低值。
- 边界、状态、决策表、权限矩阵的必需项必须有点级覆盖（按 risk tier）。
- 测试点引用的义务 ID 必须存在于台账；未知 ID → blocker。
- 测试点的 `coverage_evidence` 必须包含 `required_evidence` 字段；缺失 → blocker。
- P0 需求无测试点（现有）保留。

### G4（用例与评审）

新增：

- 每条 `covered` 义务必须有至少一个测试用例，且 `coverage_evidence` 与 `required_evidence` 匹配；否则降级为 `uncovered` → blocker。
- `test-case-ir` v2 的 ISO 字段、九项自检、义务证据必须齐全。
- `not_applicable`：
  - LOW/MEDIUM：评审员确认 + 理由；
  - HIGH/CRITICAL：`coverage-waiver.json` 人工批准 + 验签 + 未过期。
- waiver 字段与治理（HIGH/CRITICAL）：
  - 必须有 `residual_risk_owner`、`residual_risk`、`compensating_verification[]`（≥1）、`remediation_plan.target_date`；
  - HIGH 至少 1 名批准人，CRITICAL 至少 2 名；至少 1 名是 QA/发布负责人；
  - 批准人 ≠ 设计者，批准人 ≠ `residual_risk_owner`，CRITICAL 两名批准人互不相同；
  - security/safety/资金/合规相关 CRITICAL 必须有安全/合规负责人作为第二批准人；
  - 有效期：HIGH ≤30 天，CRITICAL ≤14 天，MEDIUM/LOW ≤90 天；只能缩短。
  - 缺任一字段、职责冲突、超期、`ledger_digest` 不匹配、义务 `stale` → blocker。
- 人工批准的强制隔离：
  - `approve-waiver` 只能在独立的操作员进程运行；代理运行环境不注入 `ATD_LEDGER_KEY`，且工具平面启动代理前主动 unset。
  - 签名覆盖 `waiver + obligation_id + ledger_digest + approved_at + expires_at + approved_by[]`，防止事后替换义务或批准人。
  - `approved_by` 由 OS 用户 + 密钥 ID 组成；v1 不接 SSO，作为已知限制写入审计报告。
  - 缺密钥、缺签名、过期、义务摘要不匹配 → blocker。
  - 任何 CRITICAL waiver 在 G5 需要发布负责人显式签核，并把残余风险与补偿性验证写入发布报告。
- 评审员独立性证据：G4 检查 `review-input/manifest.json` 与审计事件，确认第一遍未读取 `test-point-ir`/`test-case-ir`/台账/处置提议；绕过路径防护 → blocker。
- `pending`：
  - CRITICAL/HIGH：blocker；
  - MEDIUM/LOW：进入残余风险清单，评审员确认。
- 风险覆盖：每条 Risk IR 风险必须有测试证据或批准 waiver；CRITICAL/HIGH 100%。
- 评审员第一遍产生的 `review-obligations.json` 必须全部进入台账并有处置；未处置 → blocker。
- 评审报告必须包含 `coverage_review` 段：L1–L4、分族处置、遗漏狩猎发现、九项质量结论。
- 现有 90 分阈值、critical findings、blockers 保留。

### G5（发布）

新增：

- 台账封存进生命周期台账；`content_hash` 与 summary 一并签名。
- 无 `uncovered`/`stale`；无过期 waiver；无 HIGH/CRITICAL pending。
- 任何 CRITICAL waiver 必须有发布负责人签核；签核内容包含残余风险、补偿性验证完成状态、remediation target date。
- `acceptance-test-design.md` 必须包含覆盖报告、处置表、残余风险、豁免清单。
- 发布态产物不可变（现有）。

## 13. 技能与提示词变更

### 13.1 技能清单

现有 16 个技能：

| 技能 | 变更 |
|---|---|
| `requirement-analysis` | 增加结构化事实抽取、`pending_info` 触发条件、禁止猜阈值 |
| `experience-retrieval` | 经验映射到义务/风险提示；不复制用例 |
| `test-strategy` | 增加 coverage targets、risk tier、N/A/pending 政策、方法-义务映射 |
| `test-modeling` | 增加模型完整性判定：状态×事件矩阵、决策表完整性、角色矩阵、数据关系 |
| `test-point-design` | **重写**：义务驱动，逐条产出测试点+证据；退出前无 uncovered |
| `test-case-standard` | **重写**：ISO 29119-3 字段 + 九项标准 + 自检 + 禁用词 |
| `coverage-analysis` | **重写**：L1–L4 公式、台账 summary、分族/风险缺口；不造数字 |
| `review-rubric` | **重写**：双推导、遗漏狩猎、九项标准、证据评审、评分表 |
| `risk-analysis` | 风险必须关联义务/需求；风险覆盖义务 |
| `document-diff` | 变更后标记受影响义务 |
| `semantic-change-analysis` | 语义变更映射到义务影响 |
| `impact-analysis` | 影响传播包含义务 ID |
| `incremental-generation` | 只更新受影响义务/用例；稳定 ID；旧证据重置 stale |
| `regression-review` | 验证未受影响义务与证据不变 |
| `experience-mining` | 候选经验需标注可映射的 family/维度 |
| `atd-pipeline` | 增加台账生成/检查/豁免工具调用 |

新增 4 个技能：

1. `coverage-obligation-derivation`：解释目录、谓词、生成规则、ID 稳定性、pending_info 语义；供工具文档与代理共用。
2. `test-design-checklist`：SFDIPOT、CRUD、角色矩阵、状态×事件、输入校验分类、时间/时区、i18n、接口、事件、文件、NFR、安全（OWASP 子集）等可勾验清单。
3. `omission-hunt`：评审员第一遍专用；从来源独立推导义务，禁止看设计侧台账/测试点；输出 `review-obligations.json`。
4. `test-case-quality-review`：九项标准的评审清单、反例库、证据要求。

`skills/registry.yaml` 更新：版本号、`depends_on_rules`、`depends_on_methods`、`applicable_phases`、`golden_examples`。

### 13.2 提示词变更

| 提示词 | 变更 |
|---|---|
| `requirement-analyzer.md` | 输出结构化字段；缺失信息进入 ambiguity/pending；不得猜 |
| `experience-retriever.md` | 经验→义务/风险映射 |
| `test-strategist.md` | 读取台账；声明 coverage targets；方法选择覆盖 family |
| `test-modeler.md` | 模型完整性自检 |
| `test-point-designer.md` | 输入台账；逐条义务；N/A/pending 提议；退出条件 |
| `module-case-designer.md` | 输入分配义务；ISO 字段+证据+九项自检；禁止模糊词 |
| `risk-explorer.md` | 风险关联义务；风险覆盖义务 |
| `independent-reviewer.md` | 两遍：先遗漏狩猎（不看设计侧产物），再证据/九项评审；输出 review-obligations 与 review-report |
| `document-assembler.md` | 渲染 L1–L4 覆盖报告、处置表、残余风险、豁免 |
| 变更流水线提示词 | 义务重验证、stable ID、stale 处理 |

## 14. 评估与黄金语料

### 14.1 新增指标

`tools/atd/metrics.py`：

```text
obligation_total
obligation_disposition_completeness
point_obligation_coverage
obligation_evidence_coverage
tuple_coverage
near_duplicate_warnings
obligation_coverage_by_family
obligation_coverage_by_risk_tier
risk_coverage_weighted
case_quality_machine_checks_pass_rate
case_iso_field_completeness
reviewer_obligations_added
reviewer_obligations_unaddressed
stale_obligations
waiver_count_by_risk
waiver_age_days_max
waivers_expiring_within_30d
waivers_with_incomplete_compensating_verification
```

### 14.2 阈值

`evaluation/thresholds.json` 增加第 10 节默认值；黄金语料每个样本增加：

```yaml
coverage_expectations:
  obligation_count_min: ...
  required_families: [...]
  critical_obligations_all_covered: true
  disposition_completeness: 1.0
```

### 14.3 黄金样本

新增至少 4 个“遗漏陷阱”样本：

1. 状态机：合法迁移都覆盖，但非法迁移未覆盖 → G3/G4 必须失败。
2. 权限矩阵：只测管理员成功路径，漏“普通用户操作他人资源” → G4 必须失败。
3. 时间：跨时区/月末/闰年 → 缺少 time 义务 → G4 失败。
4. 接口：只测 200，漏 400/500/错误体 → G4 失败。
5. 评审员独立发现：设计侧台账完整，但评审员发现跨模块遗漏 → G4 必须要求处置。

### 14.4 一致性不变量

`conformance/expected/invariants.json` 增加：

- 无 `uncovered`/`stale` 的 CRITICAL/HIGH 义务；
- 无 covered 义务缺 case 级证据；
- 无 HIGH/CRITICAL N/A 缺人工 waiver；
- 无 pending 在 CRITICAL/HIGH；
- 无重复 `obligation_id`；
- summary 计数等于明细计数；
- 台账 `source_artifact_hashes` 与输入一致；
- `pending_info` 未被静默丢弃（必须出现在 disposition 或 gaps）；
- `intent_hash` 精确唯一；
- 有 `parameter_model` 时 `tuple_coverage` 达到策略强度。

## 15. 兼容与迁移

1. `test-point-ir`、`test-case-ir` 升级到 schema `2.0`；新字段在 v2 必填。
2. 新产物 schema 版本 `1.0`。
3. 旧运行在 `run.json` 标记 `coverage_profile: legacy`；G3/G4 跳过义务规则，保留现有覆盖率/可追溯性检查。
4. 新运行默认 `coverage_profile: obligation-v1`。
5. `migrate-run` 扩展：
   - `--to-coverage-profile obligation-v1`：为旧运行生成台账；无法从旧产物恢复结构化事实时，生成 `pending_info` 义务，不伪造覆盖。
   - 迁移是显式操作，默认 dry-run。
   - 迁移时必须显式处置 `pending_confirmation` 与 `deprecated`：前者生成 `pending_info`，后者写入 `exclusions[]`；不得通过删除来源对象降低分母。
   - 旧产物中的自由文本 roles/states/boundaries 只有在能解析出结构化实例时才生成具体义务；否则生成 `*_SHAPE_MISSING`。
6. 黄金参考运行 `ORD-001` 必须在 v2 下重新生成，包含台账、处置、豁免（如需要）、九项自检；作为新基线。
7. `build.py` 把 `coverage/` 目录打进 Claude Code 与 DSH 包；DSH 能力检查 fail closed。
8. README、skills/registry、rules/README、evaluation/README 更新。

## 16. 验收标准

实现完成后，以下全部满足才算完成：

1. `coverage/catalog.yaml` 可加载、可校验；未知谓词/未知 family fail closed。
2. 生成器对同一输入产生相同义务 ID 与顺序；黄金单测通过。
3. 台账 schema 校验通过；summary 与明细一致。
4. G3 对“P0 边界义务未覆盖”的 fixture 返回 blocker。
5. G4 对“covered 义务无 case 证据”的 fixture 返回 blocker。
6. G4 对“HIGH N/A 无 waiver”的 fixture 返回 blocker。
7. G4 对“评审员义务未处置”的 fixture 返回 blocker。
8. 用例缺 ISO 字段 → schema/G4 失败。
9. 模糊词且无具体值 → `QA-CASE-103` 失败。
10. 重复意图 → `QA-CASE-110` 失败。
11. legacy 运行仍通过原有门禁。
12. ORD-001 在 v2 下通过 G1–G5，且 `obligation_disposition_completeness=1.0`。
13. 黄金语料 5 个遗漏陷阱样本全部按预期失败/通过。
14. `python3 -m unittest discover -s tools/atd/tests -t . -v` 全绿。
15. `python3 evaluation/run_golden.py` 全绿。
16. README/skills/rules 文档更新；无“只填字段不校验”的规则。
17. 不生成、不执行测试代码。
18. v2 运行中 A1/A4 结构化形状缺失时生成 `pending_info`，不得静默产生 0 条义务；P0/P1 被 G1/G2 阻塞。
19. 状态机 `uncovered → point_covered → covered` 与 `→ stale` 有单测；G3/G4 分别使用点级/用例级指标。
20. 文档版本/章节变化不改变义务 ID；实例判别字段不同则 ID 不同。
21. 评审员第一遍只读 `review-input/`；路径防护能阻止读取 `test-point-ir`/`test-case-ir`/台账/处置提议，并留审计事件。
22. 代理运行环境无 `ATD_LEDGER_KEY`；仿造或复用 waiver 被验签拒绝。
23. 有 `parameter_model` 时生成 pairwise/深组合元组并计算 `tuple_coverage`；缺模型时生成 `pending_info`。
24. `intent_hash` 由工具计算；精确重复阻塞，近似重复（Jaccard ≥ 0.85）只告警。
25. `deprecated` 对象不生成义务且记入 `exclusions[]`；`pending_confirmation` 生成 `pending_info` 并计入分母。
26. HIGH/CRITICAL waiver 缺 `residual_risk_owner` 或 `compensating_verification` → G4 blocker。
27. CRITICAL waiver 少于 2 名批准人、批准人 = 设计者/风险责任人、缺 QA/发布或安全/合规批准人 → blocker。
28. `ledger_digest` 变化、义务 `stale` 或超过 `expires_at` → waiver 自动失效并阻塞。
29. 存在 CRITICAL waiver 但缺 G5 发布负责人签核 → blocker。
30. `waived` 不计入 `obligation_evidence_coverage` 分子；报告包含 waiver 等级、剩余天数、补偿性验证完成状态。

## 17. 本设计做出的取舍与待定项

### 17.1 已做出的取舍（builder 可按此实现）

1. 目录放在 `coverage/catalog.yaml`，不塞进 `methods/catalog.json`；方法与目录通过 `technique` 字段关联。
2. 台账由工具平面生成，代理只读；`coverage-disposition-ir` 单独承载 N/A/pending 提议。
3. waiver 走人工 CLI，复用生命周期台账的 HMAC 机制；HIGH/CRITICAL 必须有残余风险责任人、补偿性验证、职责分离；CRITICAL 双人审批、≤14 天、G5 发布签核。
4. L1–L4 为主；L5 明确不做；L6 用黄金集/评审代理。
5. v1 先实现 13 个 family；`file`/`event`/`integration`/`reviewer` 可按谓词逐步启用。
6. 现有 3 条全局规则保留为基线；新规则按 `schema_version` 与 `risk_tiers` 生效。
7. 旧运行 default legacy；新运行 default obligation-v1。
8. 覆盖率数字只由工具平面产生；代理不得自报。

### 17.2 原始开放问题（均已有默认）

1. MEDIUM 的 N/A 是否需要人工批准，还是评审员确认即可？（本设计默认后者）
2. v1 是否启用完整 OWASP WSTG 11 类，还是先启用 AUTHN/AUTHZ/SESSION/INPUT/BUSL/ERRH/CRYP/CLNT 子集？（本设计默认子集）
3. 是否在未来加入 L5 结构覆盖（需要代码输入）与 L6 变异测试？（本设计默认不做）
4. 现有客户是否必须保留 legacy profile 一段时间？保留多久？（本设计默认永久可读，但新运行不再产生 legacy）
5. waiver 的默认有效期：已按等级收紧为 CRITICAL 14 天、HIGH 30 天、MEDIUM/LOW 90 天，只能缩短。
6. 风险分层的 `interface_criticality` 来源：Interface IR 是否新增字段，还是由策略/项目规则声明？（本设计默认由策略/项目规则声明）

### 17.3 Builder-check 回填决议（2026-12-04）

以下 10 条是实现前必须定死、否则会走偏的决议；已回填到对应章节。

1. **A1/A4 结构化形状**：在 §8.5 定义为 v2 权威形状；谓词适用但形状缺失时生成 `pending_info`，P0/P1 由 G1/G2 阻塞。
2. **证据匹配**：按 §9.3.1；可推导期望值的 family 用 `equals`/`enum`，自由文本用 `present` + 评审；多条义务用按 `obligation_id` 键控的列表。
3. **稳定 ID**：`typed_target_key` 必须含实例判别字段；来源文档版本/章节不进 ID（§6.2）。
4. **Tier 与时序**：A4.5 冻结初始 Tier；A7 可抬升并重生成；A5.5 调和；评审员义务可回 A5 或 A6；最多 1 轮重生成 + 2 轮修复（§6.6/§7.1）。
5. **G3 状态**：新增 `point_covered`；G3 看点级覆盖，G4 看用例级证据覆盖（§6.3/§6.5/§12）。
6. **评审独立性**：工具强制净化 `review-input/` + 路径防护 + 审计事件，不靠提示词自觉（§7.1/§12）。
7. **Waiver 人工性**：独立操作员进程审批；代理环境不注入 `ATD_LEDGER_KEY`；签名覆盖 ledger digest；v1 身份 = OS 用户 + key ID；HIGH/CRITICAL 必须有残余风险责任人、补偿性验证、职责分离；CRITICAL 双人审批且 ≤14 天（§6.3.1/§12）。
8. **L4 范围**：v1 条件式实现；有结构化因子则强制，缺 `parameter_model` 生成 `pending_info`（§8.7）。
9. **意图唯一性**：工具计算 `intent_hash`；精确重复 blocker；近似重复 Jaccard ≥ 0.85 记 warning（§9.3.2）。
10. **来源状态**：`active` 生成并计入；`pending_confirmation` 生成 `pending_info` 且按未覆盖计入分母；`deprecated` 排除并记录；缺模型生成 `*_MISSING`（§8.6）。

### 17.4 仍需产品方确认（非阻塞，均有默认）

1. 企业身份：v1 默认 OS 用户 + HMAC key ID；若客户要求 SSO/审批流，另立项目。
2. OWASP 全量 11 类 vs 子集：默认子集。
3. L5 结构覆盖 / L6 变异测试：默认不做。
4. legacy profile 保留期限：默认永久可读，但新运行不再产生 legacy。

### 17.5 v1 已知实现限制（显式记录，不静默降级）

以下限制已由最终评审确认；v1 不假装满足，并在 README、审计事件与门禁行为中可见：

1. **批准人身份/角色**：v1 的 `approved_by` 只表示 OS 用户 + HMAC key ID，不接
   QA/发布/安全/合规角色注册表。因此 v1 **不声明 AC27 的角色强制力**；职责分离、
   CRITICAL 双人审批、有效期与补偿性验证仍强制。`approve-waiver` 审计事件写入
   `identity_enforcement: os_user_and_key_only` 与 `role_registry_enforced: false`。
   若客户要求 SSO/角色审批流，另立项目。
2. **评审员路径防护**：v1 由工具生成 `review-input/` 净化副本、`manifest` 和审计，
   G4 拒绝泄漏设计侧产物的清单；但工具平面无法在操作系统层阻止评审代理读取任意
   路径。宿主必须提供沙箱/权限隔离，路径防护只是纵深防御。
3. **点级覆盖**：`point_covered` 在 G4/G5 对所有风险层都阻塞；只有 G3 接受点级
   覆盖。
4. **豁免摘要**：`waiver_digest` 绑定 `(obligation_id, risk_level)` 而非易变的
   `status`，避免应用豁免后自我失效；来源变化导致义务 `stale` 时，已应用豁免也失效。
   HIGH/CRITICAL 豁免必须已有 N/A/pending 处置，不能替代处置。
5. **废弃来源**：新派生也会把 `deprecated` 来源写入 `exclusions[]`，与迁移一致。

## 18. 附录

### 18.1 义务示例

```json
{
  "obligation_id": "COB-BND-3f9a1c2e",
  "origin": "catalog",
  "family": "boundary",
  "dimension_id": "BVA",
  "coverage_item": "min_outside",
  "technique": "boundary-value",
  "target": {
    "type": "requirement",
    "id": "REQ-ORDER-001",
    "field": "amount"
  },
  "risk_level": "HIGH",
  "required_evidence": [
    {"field": "boundary_field", "match": "equals"},
    {"field": "boundary_value", "match": "equals"},
    {"field": "expected_outcome", "match": "non_empty"}
  ],
  "expected_values": {
    "boundary_field": "amount",
    "boundary_value": 200
  },
  "source_refs": [{"document": "PRD.md", "version": "1.3", "section": "3.2"}],
  "status": "uncovered",
  "covered_by": {"test_point_ids": [], "test_case_ids": []},
  "disposition": null
}
```

### 18.2 处置提议示例

```json
{
  "artifact_type": "coverage_disposition_ir",
  "dispositions": [
    {
      "obligation_id": "COB-TIME-DST-9a7b",
      "requested_disposition": "pending",
      "rationale": "来源未定义夏令时切换期间订单到期时间的处理方式",
      "question": "在 DST 切换的 02:00–03:00 不存在区间，订单到期时间应顺延、提前还是拒绝创建？",
      "owner": "product-owner",
      "severity": "high",
      "source_refs": [{"document": "PRD.md", "section": "5.1"}]
    }
  ]
}
```

### 18.3 豁免示例

```json
{
  "artifact_type": "coverage_waiver",
  "waiver_id": "WVR-2026-0012",
  "obligation_id": "COB-EXC-TIMEOUT-7c1d",
  "risk_level": "HIGH",
  "reason_code": "environment_unavailable",
  "rationale": "测试环境无法模拟银行侧超时；已用契约测试覆盖错误映射，但未覆盖真实超时",
  "residual_risk": "银行超时场景在预发环境未验证，可能在首次真实超时时暴露错误提示或重复扣款",
  "residual_risk_owner": "payments-oncall@example.com",
  "compensating_verification": [{
    "type": "contract_test",
    "description": "银行超时响应映射到 ERR-BANK-TIMEOUT 的契约测试",
    "evidence_ref": "TC-CONTRACT-BANK-014"
  }, {
    "type": "monitoring_alert",
    "description": "生产环境银行超时率与重复扣款告警",
    "schedule": "持续监控，5 分钟窗口"
  }],
  "remediation_plan": {
    "description": "在预发环境接入银行故障注入（Toxiproxy）并补真实超时用例",
    "target_date": "2027-01-15"
  },
  "approved_by": ["qa-lead@example.com"],
  "approved_at": "2026-12-04T10:00:00Z",
  "expires_at": "2027-01-03T10:00:00Z",
  "ledger_digest": "sha256:...",
  "signature": "hmac-sha256:..."
}
```

CRITICAL waiver 还需要第二名批准人（其中至少一名为 QA/发布负责人；安全/合规相关需安全/合规负责人），`expires_at` 不超过 14 天，并在 G5 取得发布负责人签核。

### 18.4 规则示例

```yaml
id: QA-COV-101
name: 覆盖义务必须全部处置
scope: global
category: coverage
priority: 100
type: mandatory
condition:
  - artifact_contains_coverage_ledger
instruction:
  - 每条义务必须为 covered / not_applicable / pending / waived 之一
  - 未处置义务不得进入 G3/G4
validation:
  - obligation_all_dispositioned
risk_tiers: [CRITICAL, HIGH, MEDIUM, LOW]
schema_versions: ["2.0"]
version: 1.0.0
enabled: true
```

### 18.5 九项质量标准自检清单（代理用）

```text
[ ] Correctness：每条预期结果都能追溯到义务/来源
[ ] Feasibility：前置条件、数据、环境、权限可满足
[ ] Necessity：意图唯一，非重复
[ ] Understandability：单一解释，无未定义占位符
[ ] Traceability：需求/规则/测试点/义务/来源齐全
[ ] Consistency：命名、格式、粒度一致
[ ] Precision：数据是具体值，预期结果可观察可判定
[ ] Completeness：ISO 29119-3 字段齐全
[ ] Conciseness：步骤无冗余
```
