# ATD 自动化补齐设计（R-001–R-005、R-007、R-008、R-010）

日期：2026-12-05
状态：待评审（builder check 后定稿）
范围：把已实现的自动化 E1–E11 补成**可治理、可积累、可交付、可增量、可回归**的闭环。
关联：`ROADMAP.md`、`docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md`
不做：`R-006` 真实场景、`R-009` 控制台补全（2026-12-05 决定取消）。

## 1. 意图与背景

自动化主链路已经能跑：E1 设计、E3 规划、E4 骨架、E5/E6 代码与关键字、E7 静态校验、
E8 预检、E9 执行、E10 归因、E11 评审，E-G1–E-G4 都有确定性门禁和测试；`pytest-local`
与 `mock-pytest` 也已接入。

但它还不是一条**可交付的保障链路**：

- 规则散落在 `code_validate.ts` / `automation_review.ts` 的硬编码检测里，不可治理；
- 经验库只服务首次设计，自动化失败不会沉淀，下次生成也不会变好；
- E-G5、封存、发布没有实现，验证完的代码只能留在 staging workspace；
- `environment-profile-ir` 没接，环境、测试床、凭据没有统一建模；
- `automation-change` 的 E-C-G1–E-C-G5 没落成独立门禁，增量执行不可信；
- 没有自动化黄金参考，能力回归没有基线；
- README 仍写着「未实现 pytest 执行」，与实际代码不一致；
- E4/E8/E9 由代理在会话里逐个调 CLI，编排不确定、不可断点续跑。

本设计把上述 8 个缺口一次性收敛，但不改变现有 A1–A9 / C1–C7 / G1–G5 / C-G4 的语义。

## 2. 目标与非目标

### 2.1 目标

| 目标 | 对应需求 |
|---|---|
| 自动化检测变成可加载、可作用域选择、可追溯的规则资产 | R-001 |
| 自动化设计/生成/调试能检索并沉淀经验，候选经验人工转正 | R-002 |
| E-G5 封存 + 发布闭环，发布前目标仓库不变 | R-003 |
| 环境/测试床/凭据统一建模，秘密只引用 | R-004 |
| 增量变更门禁独立可跑（含 E-C-G5 封存），未受影响资产有哈希证明 | R-005 |
| 自动化黄金参考 + conformance 不变量 | R-007 |
| 文档与代码/测试状态一致 | R-008 |
| 确定性流水线可断点续跑，代理只做代码填充和评审 | R-010 |

### 2.2 非目标

- 不实现 `lingce-pytest`、`automation-session`、browser/mcp/desktop 场景（R-006 已取消）。
- 不新增控制台专用视图（R-009 已取消）；现有执行/预检/flake/评审/变更视图保留。
- 不做 git 提交、PR 创建或远程仓库操作；发布只做文件复制。
- 不做容器/远程强沙箱；`pytest-local` 仍是本地子进程隔离。
- 不做多租户、RBAC、远程执行平台。
- 不做纯 LLM 自由生成；仍是确定性脚手架 + 代理填实现。

### 2.3 反目标

- 规则变成代理自报，或门禁结论可被规则文件绕过。
- 经验被当作执行证据，或候选经验自动转正。
- 未过 E-G5 就把代码写进目标仓库。
- mock 结果被当作真实保障。
- 为了增量而把「未受影响」误报成「已验证」。
- 自动化产物出现第二套状态源（额外 manifest/flowdata）。

## 3. 约束

- **运行时不倒挂**：核心工具平面 Node >= 20；不得 import Python。Python/pytest 只在
  `tools/atd/execution_pytest.ts` 的子进程边界里出现。
- **IR 唯一真相**：`test-case-ir`、`automation-design-ir`、`automation-plan-ir`、
  `code-manifest`、`execution-report-ir` 等仍是唯一真相；文档、控制台、报告都是视图。
- **工具平面裁决**：代理只写草稿；ID、哈希、门禁、生命周期、覆盖率只由工具写。
- **向后兼容**：`automation.enabled=false` 的运行行为不变；旧运行没有
  `environment-profile-ir` / `experience-context` 时按现有路径跑，不强制迁移。
- **staging workspace**：生成、校验、执行只写 `<run>/workspace/code/`；E-G5 前目标仓库不变。
- **安全边界**：沿用 `ATD_ALLOWED_ROOTS`、pre-tool-use 守卫、redact、`ATD_LEDGER_KEY`。
- **不破坏现有测试**：`npm run test:atd`、console 测试、golden eval、conformance 默认全绿。

## 4. 本次设计做出的判断

以下是我为了让设计可落地而做的调用，均可推翻；推翻会改变对应小节。

| # | 判断 | 理由 |
|---|---|---|
| D1 | `AUTO-*` 规则放 `rules/global/`，用 `condition` facts 限定只在自动化产物出现时选中；**全部 AUTO 规则使用可覆盖类型**，项目可用同 ID 覆盖，但覆盖必须显式并记录原因 | 用户 2026-12-05 确认「全部可覆盖」；用 `default` 避免改 `resolveRuleConflicts` 的 mandatory 语义，同时保留覆盖审计 |
| D2 | 规则迁移采用 `shadow → authoritative` 两阶段，默认 shadow 一个版本 | 硬编码检测已有测试，直接替换风险高；shadow 可做逐条 parity |
| D3 | 经验候选只能由人通过 `approve-experience` 转正，代理不得调用；检索只返回 `status: active` | 与现有「候选经验绝不自动发布」和 waiver 的职责分离一致 |
| D4 | 发布只复制文件，不做 git 提交；目标文件哈希不同且未给 `--force` 时阻断 | 本期范围最小；git 入库留到后续需求 |
| D5 | `environment-profile-ir` 是权威源；外部配置只作为一次性导入投影，不回读覆盖 | 避免双状态源，符合原设计 §6.4 |
| D6 | 编排收敛为「确定性 pipeline runner + 薄代理 checkpoint」 | E4/E8/E9 不需要模型判断；工具做多步确定性工作，代理每次只调一个工具 |
| D7 | 黄金参考分两层：`mock-pytest` 契约路径始终可跑；`pytest-local` 真实路径用环境变量开启 | CI 不一定有 Python/pytest，不能让黄金评估被环境卡死 |
| D8 | 交付顺序按 `ROADMAP.md` 批次 A→B→C→D，不做大爆炸合并 | 每批独立可验收，回滚面小 |
| D9 | 自动化生命周期门禁按 `capability_profile.automation.scope` 映射：`full` → E-G4/E-G5，`incremental` → E-C-G4/E-C-G5；`transition-artifact --gate` 可显式覆盖 | 自动化既可能是 run 内的 step，也可能是独立 linked run；显式 scope 比猜 `dag` 稳 |
| D10 | 黄金参考分 `contract` 与 `assurance` 两种 `assurance_scope`；mock 只在 `contract` 合法，`verified` 只由非 mock 证据产生 | 解决契约参考与正式保障的口径冲突 |
| D11 | 候选经验沿用 `candidate-experience.json` 的 `experiences[]` envelope，`id` 即候选 ID，新增 `type` 决定写入目录；人工 `approve-experience --id/--all` 转正 | 与现有 experience-miner 产物兼容，不造第二套格式 |
| D12 | 本期 `--config` 只支持项目 env YAML；lingce 投影与真实场景一起延后（R-006 已取消） | 不实现一个不存在的配置格式 |

## 5. 详细设计

### 5.1 R-001 自动化规则治理

#### 5.1.1 规则资产

在 `rules/global/` 新增首批 `AUTO-*` 规则。规则结构完全复用现有 schema：
`id / name / scope / category / priority / type / condition / instruction / validation /
risk_tiers / severity / version / enabled`。

| 规则 ID | 检查 | validator | 默认严重度 |
|---|---|---|---|
| `AUTO-CODE-101` | 危险调用（`os.system`、`subprocess`、`eval`、`exec`、`__import__`、`pickle.loads`、`shutil.rmtree`） | `automation_no_dangerous_calls` | blocker |
| `AUTO-CODE-102` | 明文密码/令牌/密钥 | `automation_no_hardcoded_secrets` | blocker |
| `AUTO-CODE-103` | 恒真/自比断言（`assert True`、`assert x == x`） | `automation_no_trivial_assertions` | blocker |
| `AUTO-CODE-104` | 空测试（函数体只有 `pass` / `...` / 注释） | `automation_no_empty_tests` | blocker |
| `AUTO-CODE-105` | P0/P1 用例不得留无理由 stub/skip | `automation_high_risk_no_stub` | blocker（P2/P3 降为 warning） |
| `AUTO-CODE-106` | 断言强度（只断言状态码、缺业务字段） | `automation_assertion_strength` | 按风险层 |
| `AUTO-CODE-107` | 数据隔离（唯一前缀或清理动作） | `automation_data_isolation` | 按风险层 |
| `AUTO-CODE-108` | `@case` 元数据、文件名、路径与 `code-manifest` 绑定一致 | `automation_manifest_binding` | blocker |
| `AUTO-EXEC-101` | 预检 `blocking` 非空即阻断 | `automation_preflight_blocking` | blocker |
| `AUTO-EXEC-102` | 失败结果必须有 `failure_category` | `automation_failures_classified` | blocker |
| `AUTO-EXEC-103` | `skipped` 必须有非空 `skip_reason` | `automation_skip_reason` | blocker |
| `AUTO-EXEC-104` | 正式运行不得使用 `mock-*` 证据 | `automation_no_mock_evidence` | blocker |
| `AUTO-EXEC-105` | P0/P1 flaky 阻断 E-G3 | `automation_high_risk_flake` | blocker |
| `AUTO-REVIEW-101` | 评审报告结构与 `input_manifest_hash` 绑定 | `automation_review_binding` | blocker |
| `AUTO-REVIEW-102` | 有 blocker finding 时 verdict 必须为 fail | `automation_review_blockers` | blocker |
| `AUTO-REVIEW-103` | 评审证据必须来自 `execution-report-ir`，不是自报 | `automation_review_evidence_source` | blocker |

**可覆盖性**（用户 2026-12-05 确认：全部可覆盖）：

- 所有 AUTO 规则使用 `type: default`，项目可用同 ID 规则覆盖；不需要放宽现有
  `resolveRuleConflicts` 的 mandatory 语义。
- 覆盖必须是显式的同 ID 项目规则，附非空 `instruction` 或 `reason`；不允许在项目规则里用
  `enabled: false` 静默关闭 AUTO 规则。
- 门禁输出记录 `rule_overrides: [{rule_id, scope, reason, rule_hash}]`；覆盖不会让门禁
  「看不见」该规则，只改变其 severity / 阈值 / instruction。
- 项目规则的 `validation` 必须与全局规则兼容；不能把检测项替换成空 validation 来绕过。

规则示例：

```yaml
id: AUTO-CODE-103
name: 禁止恒真与自比断言
scope: global
category: automation_code
priority: 100
type: default
condition:
  - artifact_contains_code_manifest
instruction:
  - 生成代码不得包含 assert True/False、assert x == x 或恒真表达式
  - 每条测试至少有一个有效断言，或显式 pytest.raises
validation:
  - automation_no_trivial_assertions
risk_tiers: [CRITICAL, HIGH, MEDIUM, LOW]
severity: blocker
version: 1.0.0
enabled: true
```

#### 5.1.2 模块与 API

新增 `tools/atd/automation_validators.ts` 与 `tools/atd/automation_rules.ts`：

- `automation_validators.ts`：只依赖 `common.ts` 和代码解析工具，导出
  `AUTOMATION_VALIDATORS: Record<string, (rule, bundle) => RuleFinding[]>`。
- `automation_rules.ts`：复用 `rules.ts` 的 `loadRuleLayersMulti` / `selectRules` /
  `resolveRuleConflicts`，导出：

```ts
export interface AutomationRuleBundle {
  code_manifest?: Obj;
  code_files?: Array<{ path: string; content: string }>;
  execution_report?: Obj;
  flake_report?: Obj;
  review_report?: Obj;
  test_case_ir?: Obj;
  automation_plan?: Obj;
  automation_design?: Obj;
}

export interface RuleFinding {
  rule_id: string;
  severity: 'blocker' | 'warning' | 'info';
  message: string;
  case_id?: string;
  evidence?: string[];
  remediation?: string;
}

export function checkAutomationRules(
  bundle: AutomationRuleBundle,
  opts: {
    rulesRoots?: string[];
    scopes?: string[];
    facts?: string[];
    mode?: 'shadow' | 'authoritative';
  },
): { findings: RuleFinding[]; blockers: RuleFinding[]; selected_rules: string[] };
```

- `rules.ts` 的 `VALIDATORS` 合并 `AUTOMATION_VALIDATORS`，避免设计侧 `check-rules`
  遇到未知 validation 名称；`automation_validators.ts` 不 import `rules.ts`，无循环依赖。
- `condition` facts 至少包括：
  `artifact_contains_code_manifest`、`artifact_contains_execution_report`、
  `artifact_contains_automation_review`、`run_has_capability_automation`。
- 选择逻辑：只选 `scope` 匹配且 facts 满足的规则；`rules/project/` 同 ID 规则按现有
  `SCOPE_RANK` 覆盖 global。

#### 5.1.3 门禁接入与输出

- E-G2：bundle 含 `code_manifest` + `code_files` + `test_case_ir`；规则 findings 写入
  `code-validation-report.json` 的 `rules` 字段，blocker 进入门禁 `blockers`。
- E-G3：bundle 含 `execution_report` + `preflight_report` + `flake_report` +
  `test_case_ir`；blocker 进入 `gates/E-G3.json`（`AUTO-EXEC-101` 依赖 preflight）。
- E-G4：bundle 含 `review_report` + `execution_report` + `code_manifest`；blocker 进入
  `gates/E-G4.json`。
- 每条 blocker 必须带 `rule_id`；门禁结果新增 `rules_checked: string[]`、
  `rule_findings: RuleFinding[]`、`rule_overrides: RuleOverride[]`、
  `gate_checks: string[]`（可选字段，不破坏现有消费者）。

**规则负责 vs 门禁负责**：authoritative 模式只替换 §5.1.1 列出的检测项；未迁移的门禁检查
仍由 `gate.ts` / `automation_review.ts` 计算，包括覆盖义务处置、`verified` / `manual` 证据、
decision/waiver、评审 verdict 与 `input_manifest_hash` 的交叉校验。`rules_checked` 只列规则
ID，`gate_checks` 列代码级检查，二者相加才是完整门禁。

- 规则文件缺失、无法解析或 validation 名称未知：fail closed，门禁失败并报告
  `RULE_LOAD_ERROR`。

#### 5.1.4 迁移方式

1. **Shadow**：`ATD_AUTOMATION_RULES=shadow`（默认）。规则照常计算，findings 写入报告，
   但不改变门禁状态；同时运行旧硬编码检测，对比 blocker 集合。
2. **Parity 测试**：对现有自动化测试夹具逐条比较旧检测与规则检测的 blocker 集合；
   差异必须为零，或在白名单中说明。
3. **Authoritative**：`ATD_AUTOMATION_RULES=authoritative` 后，**已迁移检测**以规则为唯一
   来源；未迁移的门禁检查（覆盖义务、`verified`/`manual` 证据、评审哈希与 verdict 等）仍由
   gate 代码计算。旧检测只保留必要的解析/上下文构建函数，不再重复产生已迁移的 blocker。
4. **Off**：`ATD_AUTOMATION_RULES=off` 仅用于排障，门禁按旧路径跑；CI 不允许。

#### 5.1.5 验收

- 16 条规则可加载、校验、按 facts 选择、被项目覆盖。
- E-G2/E-G3/E-G4 的 blocker 可追溯到 `rule_id`。
- shadow 阶段旧检测与规则检测 blocker 集合一致。
- 现有 `test_automation_*`、`test_code_validate`、`test_execution_*` 全绿。

### 5.2 R-002 经验闭环

#### 5.2.1 经验资产扩展

现有 `experience/*.yaml` 字段保持不变；新增可选字段（向后兼容）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `stage` | `string[]` | `automation-design` / `code-generation` / `failure-triage` / `review` |
| `applies_to` | `string[]` | `case` / `capability` / `keyword` / `code` / `failure` |
| `scenes` | `string[]` | `common` 等；缺省表示不限 |
| `failure_categories` | `string[]` | 失败归因类别 |
| `risk_tiers` | `string[]` | 适用风险层 |
| `approved_by` / `approved_at` | `string` | 仅 `status: active` 的资产需要 |
| `source_candidate_hash` | `string` | 从候选转正时写入 |

检索仍只返回 `status: active` 且 `reuse_policy` 合法的资产；候选经验不会被检索到。

形状与过滤规则：

- 源 YAML 的 `applicability` 保持数组；`experience-context` 输出统一为数组。
  `schemas/experience-context.schema.json` 的 `applicability` 改为
  `oneOf: string | array<string>`，现有字符串 fixture 仍然合法。
- `stage` 缺失 = 适用所有自动化阶段（现有 3 个资产即此情况）；存在时必须包含当前阶段。
- `scenes` 缺失 = 不限；存在时当前场景必须在列表中（本期只有 `common`）。
- `risk_tiers` 缺失 = 不限；存在时当前用例风险层必须在列表中。
- `applicability` 词项负责匹配；`stage` / `scenes` / `risk_tiers` 是附加过滤，不替代词项匹配。
- `context_hash` = 规范化 `{stage, subject_ref, 选中资产 id + matched_terms}` 的哈希，可复现。

#### 5.2.2 新增模块与命令

新增 `tools/atd/automation_experience.ts`：

```ts
export type AutomationExperienceStage =
  | 'automation-design'
  | 'code-generation'
  | 'failure-triage'
  | 'review';

export function selectAutomationExperience(input: {
  stage: AutomationExperienceStage;
  subjectText: string;
  experiences: unknown[];
  subjectRef?: string;
}): Obj; // experience-context 形状

export function mineCandidateExperience(input: {
  executionReport: Obj;
  flakeReport?: Obj;
  triageNotes?: Obj;
  existingExperiences: unknown[];
}): Obj; // candidate-experience 形状
```

- 匹配文本来源：
  - `automation-design`：用例标题、步骤、能力名称、关键字名称；
  - `code-generation`：同上 + `automation-plan-ir` 的模块/场景；
  - `failure-triage`：`failure_category`、失败消息、代码路径、场景；
  - `review`：评审发现、断言类型、缺陷模式。
- 排序：匹配词数降序 → `confidence` 降序 → `id` 升序，保证可复现。
- 输出 `experience-context.json` 增加可选字段：
  `stage`、`subject_ref`、`context_hash`；`experiences[]` 保留现有字段和 `matched_terms`。

CLI：

```bash
# 检索（确定性，工具平面写产物）
node --import tsx tools/atd/cli.ts select-experience \
  --run-dir <run> --stage automation-design [--subject <id>] --out <path> --json

# 从失败归因产出候选（只写 candidate，不发布）
node --import tsx tools/atd/cli.ts mine-experience \
  --run-dir <run> --stage failure-triage --out <path> --json

# 人工转正（不注册为 atd_* 工具，代理不得调用）
node --import tsx tools/atd/cli.ts approve-experience \
  --candidate <candidate-experience.json> \
  --id <EXP-CAND-...> [--all] \
  --reviewer <id> --via cli --experience-root <dir> --json
```

#### 5.2.3 阶段接入

| 阶段 | 动作 | 产物/字段 |
|---|---|---|
| E1.5（E1 后） | `select-experience --stage automation-design` | `experience-context.json`；`automation-design-ir.experience_context_hash` |
| E5/E6 | 代码生成器读取 `experience-context.json` | `code-manifest.artifacts[].experience_refs[]` |
| E10.5（归因后） | `mine-experience --stage failure-triage` | `candidate-experience.json`（`status: candidate`） |
| E11 | 评审员读取 review 阶段上下文 | 评审报告 `experience_refs[]`（可选） |

- 代理提示词更新：`automation-designer` / `automation-code-generator` /
  `automation-debugger` / `automation-reviewer` 必须读取对应 `experience-context.json`；
  经验只作为建议，不得写入断言或作为通过证据。
- `automation-design-ir` 与 `code-manifest` 用哈希引用上下文，不复制经验正文。

#### 5.2.4 转正与去重

- 候选文件沿用 `candidate-experience.json` 的 envelope：
  `{ artifact_type, experiences: [...] }`，与现有 `experience-miner` 产物一致。
- 每个候选字段：`id`（即候选 ID，`EXP-CAND-<hash12>`）、`type`、`content`、`source`、
  `source_refs`、`applicability`、`stage`、`failure_categories`、`confidence`、
  `reuse_policy`、`status: candidate`。
- `type` 决定转正目录：`defect_pattern` → `experience/defect-patterns/`，
  `test_pattern` → `experience/test-patterns/`，
  `domain_knowledge` → `experience/domain-knowledge/`，
  `anti_pattern` → `experience/anti-patterns/`（新增目录）。
- `id` 哈希输入为规范化后的 `content + applicability + stage`。
- `mine-experience` 与现有 active 资产、同 run 已有候选去重：内容哈希相同则跳过；
  默认按 ID 合并写入，`--append` 只追加新候选。
- `approve-experience` 校验 envelope schema、`source_refs`、`reviewer` 非空；按 `--id`
  转正一条，或 `--all` 转正全部；写入 `experience/<type-dir>/<id>.yaml`，`status: active`，
  记录 `approved_by`、`approved_at`、`source_candidate_hash`；同内容已有 active 资产时拒绝。
- 候选文件保留在 run artifacts 中，供审计。

#### 5.2.5 安全边界

- 经验不能替代执行证据；`verified` 仍只来自 `execution-report-ir`。
- 检索不返回历史用例正文，只返回模式/启发式（沿用 `reuse_policy`）。
- 代理不得调用 `approve-experience`；审计记录 `via: cli` 和 reviewer。
- 经验资产变化不影响已封存基线的哈希。

#### 5.2.6 验收

- E1/E5/E6/E10/E11 能读到对应阶段上下文。
- 一个真实失败 → 候选 → 人工批准 → 下次检索命中的端到端用例。
- 候选未被批准时不出现在检索结果中。
- 经验上下文可复现（同输入同排序、同 `context_hash`）。

### 5.3 R-003 发布闭环

#### 5.3.1 E-G5 通过条件

适用范围：

- `capability_profile.automation.scope=full` → `E-G5`；
- `scope=incremental` → `E-C-G5`（§5.5），把「所有计划用例」替换为「受影响用例 +
  未受影响基线哈希证明」；
- `run.json.assurance_scope=contract` → E-G5 的 contract 变体：校验封存与哈希链，
  但 `verified` 必须为 false，且不声明正式保障；
- `assurance_scope=assurance`（默认）→ 正式变体，mock 证据直接阻断。

`check-automation-gate --gate E-G5 --run-dir <run> --json` 必须全部满足：

1. E-G4 为 `pass`（incremental 用 E-C-G4），`automation-review-report.json` 的
   `verdict: pass`，且 `input_manifest_hash` 等于当前 `automation-review-input` 计算结果。
2. `execution-report-ir.json` 最新 run：所有计划用例有结果；无未归因失败；
   无无理由 skip；无 P0/P1 flaky；`assurance_scope=assurance` 时 provider 不是 `mock-*`；
   `assurance_scope=contract` 时允许 mock，但结果必须标 `evidence_kind: mock`。
3. `code-manifest.json`：每个计划代码文件存在、哈希一致、状态为 `validated` 或 `verified`。
4. `automation-coverage-ir.json`：`assurance_scope=assurance` 时 HIGH/CRITICAL 义务
   `verified=true`，或有合法 waiver / 人工执行证据；`contract` 时记录 `assurance_open`，
   不要求 `verified=true`，但 summary 与明细必须一致。
5. `run.json.capability_profile.automation.enabled=true`；没有 open decision。
6. 所有自动化产物已通过生命周期 `approved`（见 5.3.4）。

结果写 `gates/E-G5.json` 并更新 `run.json.gates["E-G5"]`。

#### 5.3.2 封存

```bash
node --import tsx tools/atd/cli.ts seal-automation-baseline \
  --run-dir <run> --baseline-dir <baseline> --json
```

- 要求 E-G5 `pass`；baseline 目录已存在时拒绝（不可变）。
- 复制自动化产物与 `workspace/code/` 代码；JSON 产物用 `sealArtifact` 封存。
- 写 `automation-baseline-manifest.json`：

```json
{
  "artifact_type": "automation_baseline_manifest",
  "baseline_id": "AUTO-BL-...",
  "parent_baseline_id": null,
  "change_set_hash": null,
  "run_id": "RUN-...",
  "created_at": "...",
  "files": [{ "path": "artifacts/execution-report-ir.json", "sha256": "..." }],
  "code_files": [{
    "code_artifact": "tests/order/test_create_order.py",
    "source_path": "workspace/code/tests/order/test_create_order.py",
    "target_path": "tests/order/test_create_order.py",
    "sha256": "..."
  }],
  "code_manifest_hash": "sha256:...",
  "execution_report_hash": "sha256:...",
  "review_report_hash": "sha256:...",
  "environment_fingerprint": "sha256:...",
  "adapter": { "provider": "pytest-local", "provider_version": "..." }
}
```

- incremental 运行时 `parent_baseline_id` 指向被比较的基线，`change_set_hash` 绑定
  `automation-change-set.json`；full 运行时两者为 null。
- 基线不可变：再次发布同目录失败；`verify-lifecycle --baseline-dir` 可复核 manifest 哈希。

#### 5.3.3 发布

```bash
node --import tsx tools/atd/cli.ts publish-automation-code \
  --run-dir <run> --baseline-dir <baseline> --target-root <repo> \
  [--force] [--dry-run] --json
```

算法：

1. 校验 baseline manifest 与当前文件哈希；校验 `target_root` 在 `ATD_ALLOWED_ROOTS` 内。
2. 对每个 `code_files[]`：
   - 目标不存在 → 复制；
   - 目标哈希相同 → `unchanged`；
   - 目标哈希不同且无 `--force` → 阻断，记录 `failed`；
   - 有 `--force` → 复制并记录 `overwritten`。
3. 先写临时文件再 rename，避免半写文件；单个文件失败即停止，已复制文件保留并记录。
4. 写 `publish-record.json`：

```json
{
  "artifact_type": "publish_record",
  "run_id": "RUN-...",
  "baseline_id": "AUTO-BL-...",
  "target_root": "/abs/path",
  "published_at": "...",
  "published_by": "<os-user>",
  "status": "published | publish_failed",
  "files": [{
    "source": "...",
    "target": "...",
    "source_hash": "sha256:...",
    "target_hash": "sha256:...",
    "action": "copied | unchanged | overwritten | failed"
  }],
  "error": null
}
```

- 发布失败不回滚已验证产物；基线标记 `publish_failed`，审计记录失败文件。
- 不做 git 提交/PR；发布记录只证明文件复制与哈希。

#### 5.3.4 生命周期接入

- 自动化 run 由 `run.json.capability_profile.automation` 标识：

```json
{
  "capability_profile": {
    "automation": {
      "enabled": true,
      "scope": "full",
      "scenes": ["common"],
      "execution_adapter": "pytest-local",
      "profile_source": "init-run | plan-workflow | derived | migrate"
    }
  }
}
```

- 写入点：`init-run --automation off|auto|full --automation-scope full|incremental`
  写入；`plan-workflow` 通过新的确定性 `set-automation-profile` 更新；
  `derive-automation-design` 在已有自动化产物但缺 profile 时补
  `enabled=true, scope=full, profile_source=derived`；`migrate-run --apply` 为旧 run 回填。
- 生命周期门禁映射：
  - `scope=full` → `approved` 要求 `E-G4`，`published` 要求 `E-G5`；
  - `scope=incremental` → `approved` 要求 `E-C-G4`，`published` 要求 `E-C-G5`；
  - 设计/变更运行保持 `G4/G5`、`C-G4` 不变；
  - `scope=off` 或缺失 → 按现有行为，不参与自动化门禁。
- `transition-artifact` 增加可选 `--gate <gate>`，显式覆盖推导；未指定时按
  `capability_profile.automation.scope` 推导。linked automation run（`run.json.upstream`）
  默认 `scope=full`。
- `verify-lifecycle` 同时校验自动化产物与 `automation-baseline-manifest.json`。

#### 5.3.5 验收

- E-G5 对缺评审、哈希不匹配、mock 证据、未归因失败、未封存产物均阻断。
- `seal-automation-baseline` 二次执行失败；manifest 哈希可复核。
- 发布 `--dry-run` 不写文件；无 `--force` 遇到不同哈希文件阻断；`--force` 记录
  `overwritten`；失败写 `publish_failed`。
- 发布前目标仓库无变化；发布后目标哈希与记录一致。

### 5.4 R-004 环境档案

#### 5.4.1 Schema

新增 `schemas/environment-profile-ir.schema.json`，业务字段：

```json
{
  "artifact_type": "environment_profile_ir",
  "env_types": ["order-test"],
  "default_env_type": "order-test",
  "testbeds": [{
    "name": "tb-order-01",
    "env_type": "order-test",
    "variables": { "base_url": "https://..." },
    "secret_refs": ["ORDER_API_TOKEN"],
    "capabilities": ["common"]
  }],
  "executors": [{
    "name": "local-01",
    "kind": "local",
    "base_url": null,
    "token_ref": null,
    "headless": true
  }],
  "mcp_endpoints": [],
  "redaction": { "mode": "secrets" },
  "secret_file": null,
  "source": { "kind": "cli | project-yaml", "path": null, "hash": null },
  "environment_fingerprint": "sha256:..."
}
```

规则：

- `variables` 只放非敏感值；敏感值只能进 `secret_refs`。
- `secret_file` 只存绝对路径，不存秘密值；解析顺序：进程 env → `secret_file` → 适配器。
- `environment_fingerprint` 由工具对规范化 profile（**排除 secret 值**）计算，可复现。
- 明文 secret/PII 命中 redact 规则时按 `--block-on-redactions` 阻断。

#### 5.4.2 命令

```bash
# 从参数或外部配置导入；外部配置只读，记录 source hash
node --import tsx tools/atd/cli.ts derive-environment-profile \
  --run-dir <run> --project <project> \
  [--config <yaml>] \
  [--env-type <id>] [--testbed <name>] \
  [--variable k=v]... [--secret-ref NAME]... \
  --json

node --import tsx tools/atd/cli.ts validate-environment-profile \
  --run-dir <run> [--block-on-redactions] --json
```

- `--variable` 只接受非敏感值；值命中 secret 模式时拒绝并提示改用 `--secret-ref`。
- `--config` 本期只支持项目 env YAML（lingce 投影随 R-006 取消延后），格式固定为：

```yaml
name: order-test
default_env_type: order-test
testbeds:
  - name: tb-order-01
    env_type: order-test
    variables:
      base_url: https://example.test
    secret_refs: [ORDER_API_TOKEN]
    capabilities: [common]
executors:
  - name: local-01
    kind: local
    headless: true
mcp_endpoints: []
redaction:
  mode: secrets
secret_file: /abs/path/secrets.yaml   # 可选；只存路径
```

- 导入时记录 `source.kind=project-yaml`、`source.path` 与 `source.hash`；之后 profile 是
  权威，不回读覆盖。CLI 参数与 YAML 冲突时拒绝，不做隐式覆盖。
- `validate-environment-profile` 校验 schema、secret refs 非空、无明文 secret、
  fingerprint 与内容一致。

#### 5.4.3 接入

- E3.5：工具步骤写 `artifacts/environment-profile-ir.json`；DAG 节点从 pending 改为启用。
- E3 `plan-automation`：优先从 profile 读取 `env_type` / `testbed`；缺省时用 CLI 参数，
  再缺省用 `default_env_type`。
- E8 `preflight-execution`：
  - `pytest-local` 检查 Python/pytest/code root；
  - 读取 profile 的 `env_types` / `capabilities`，不支持的场景 fail closed；
  - `secret_refs` 解析状态写入 `preflight-report-ir.checks`，不写明文。
- `execution-report-ir` 的 `env_fingerprint` 改为来自 profile；无 profile 时保持现有行为。

#### 5.4.4 验收

- schema/CLI/redact 测试通过；明文 secret 被拒绝。
- 同一 profile 的 fingerprint 稳定；变量顺序变化不影响 fingerprint。
- `plan-automation` 与 `preflight-execution` 能读取 profile；缺失时向后兼容。
- 外部配置被修改后，preflight 报告漂移（source hash 不一致），不静默覆盖 profile。

### 5.5 R-005 增量门禁

#### 5.5.1 门禁定义

`check-automation-gate` 增加 `E-C-G1`–`E-C-G5`，需要 `--baseline-dir`（E-C-G1 可显式
传 `--change-set`）。

| 门禁 | 位置 | 通过条件 |
|---|---|---|
| `E-C-G1` | change-set / incremental plan 后 | baseline manifest 可校验；change-set 与 baseline+新 `test-case-ir` 一致；incremental plan 覆盖 added/changed/removed；未受影响代码哈希与 baseline 一致；无未处置的 `missing_code` |
| `E-C-G2` | 增量 scaffold / validate 后 | 受影响文件存在且通过 `validate-code`；`preserved` 文件逐字节一致；`removed_code` 已删除；无静默覆盖人工修改（哈希不符即阻断） |
| `E-C-G3` | 回归执行后 | 执行结果覆盖全部受影响用例；未受影响用例有 baseline 哈希证明（不是重跑）；无未归因失败、无无理由 skip、无高风险 flake、无 mock 证据 |
| `E-C-G4` | 回归评审后 | 评审覆盖受影响集；`input_manifest_hash` 匹配；无 blocker；HIGH/CRITICAL 覆盖规则满足；change-set 与执行证据一致 |
| `E-C-G5` | 增量封存前 | E-C-G4 pass；评审哈希匹配；受影响用例全部有结果；未受影响用例有基线哈希证明；代码哈希一致；受影响 HIGH/CRITICAL 义务 `verified` 或有合法 waiver |

`E-C-G5` 是 `E-G5` 的增量变体：复用封存/哈希/证据检查，把「所有计划用例」替换为
「受影响用例 + 未受影响基线哈希证明」。封存时写 `parent_baseline_id` 与
`change_set_hash`；发布仍是显式 `publish-automation-code`，不自动写目标仓库。

#### 5.5.2 实现与编排

- 在 `gate.ts` 或新 `automation_change_gate.ts` 实现五个纯函数；
  `cli.ts` 的 `check-automation-gate` choices 增加 `E-C-G1`–`E-C-G5`。
- 门禁结果写 `gates/<gate>.json`，并更新 `run.json.gates`。
- `packaging/dsh/workflows/automation-change.workflow.js` 在每个阶段后调用对应门禁；
  失败抛出并停止，成功才进入下一阶段。
- 未受影响用例的哈希证明来自 `automation-change-set.json` 与
  `automation-plan-incremental-ir.json`，不重新执行。

#### 5.5.3 验收

- 五个门禁可独立运行，fixture 覆盖通过/失败路径。
- 篡改 preserved 文件、遗漏受影响用例、未归因失败、评审 blocker 均被阻断。
- 增量工作流在门禁失败处停止，不继续执行/评审。

### 5.6 R-007 自动化黄金参考

#### 5.6.1 目录

```text
evaluation/golden-dataset/automation/
  manifest.yaml
  reference/AUTO-001/
    run.json
    artifacts/
      test-case-ir.json
      automation-design-ir.json
      keyword-ir.json
      automation-plan-ir.json
      code-manifest.json
      preflight-report-ir.json
      execution-report-ir.json
      flake-report-ir.json
      automation-review-report.json
      automation-coverage-ir.json
    gates/ E-G1.json ... E-G5.json
    workspace/code/...
  fixture/
    order/                # 最小 Python 被测包 + pytest 用例
```

- 用例 5–10 条，覆盖正常、边界、异常各至少一条。
- 所有 JSON 产物带 `content_hash` 与 `status`；代码文件在 `code-manifest` 中有哈希。

#### 5.6.2 运行器

- `evaluation/run_golden_eval.ts` 增加 `kind: 'automation'`：
  - 必需产物：上述 10 个；
  - 门禁：E-G1–E-G5；
  - 校验：schema、代码哈希、执行证据可追溯、覆盖 summary 与明细一致。
- `evaluation/run_golden.ts` 的 manifest 增加 `AUTO-001` 条目。

#### 5.6.3 两层执行与两种 scope

- **契约层（默认）**：`mock-pytest` + `run.json.assurance_scope=contract`，跑 E9–E10，
  验证摄入、归因、E-G3、E-G5 contract 变体与封存；coverage `verified=false`
  （mock 不算验证）；CI 无 Python 也能跑。
- **真实层（可选）**：`ATD_E2E_PYTEST=1` 且 `python3 -m pytest` 可用时，用
  `pytest-local` + `assurance_scope=assurance`；`verified=true`；E-G5 正式变体。
  产物写入临时 run，不覆盖参考目录。
- 参考目录：`AUTO-001` 保存契约层结果；`AUTO-001-REAL` 保存真实层结果（若环境可用）。
  两者不混用，评估输出分别标记 `scope`。
- `assurance_scope=contract` 的 reference 必须显式写 `assurance_open: true`，
  不得对外声明已验证。

#### 5.6.4 Conformance 不变量

在 `conformance/run_conformance.ts` 增加（仅对含自动化产物的运行）：

1. 每个 `code-manifest` 文件哈希与磁盘一致。
2. 每条执行结果可追溯到 `code_manifest_hash` 与 `env_fingerprint`。
3. `assurance_scope=assurance` 时 `mock-*` 证据不得计入 `verified`，出现即失败；
   `contract` 时 mock 允许，但 `verified` 必须为 false，且 `assurance_open=true`。
4. E-G5 通过 ⇒ 评审 `input_manifest_hash` 匹配、基线已封存、代码哈希一致；
   contract scope 只要求封存与哈希链，不要求 `verified=true`。
5. `assurance_scope=assurance` 时 HIGH/CRITICAL 义务 `verified=false` 必须有 waiver
   或人工证据；contract scope 记录 `assurance_open`，不冒充已保障。

#### 5.6.5 验收

- `run_golden_eval --sample AUTO-001 --kind automation` 可复现。
- 篡改代码/执行报告/评审哈希时，评估与 conformance 均失败。
- 无 Python 环境时契约层仍能跑；真实层缺失不阻断默认 CI。

### 5.7 R-008 文档同步

更新清单：

1. `README.md`
   - 第 5 段与「Case YAML 与统一入口」：改为「`pytest-local` 执行与 E-G3 已实现；
     E-G5/发布、environment-profile、lingce 场景未实现」。
   - 命令示例补充：`derive-automation-design`、`sync-automation-code`、
     `preflight-execution`、`execute-automation`、`record-execution`、`analyze-flakes`、
     `automation-review-input`、`build-automation-coverage`、
     `plan-incremental-automation`、`scaffold-incremental-automation`。
   - 「未实现」清单与 `orchestration/dag/automation.yaml` notes 对齐。
   - 顶部或目录布局处链接 `ROADMAP.md`。
2. `orchestration/dag/automation.yaml` / `automation-change.yaml`
   - 去掉已实现项的「尚未实现」表述；保留真实未实现项（E-G5/发布、environment-profile）。
3. 新增 `docs/automation-commands.md`：确定性命令参考（命令、输入、输出、门禁、退出码）。
4. 可选：`tools/atd/check-docs.ts` 校验 README 是否列出全部自动化 CLI 命令；
   不在本期强制。

验收：README、DAG notes、`docs/automation-commands.md` 与代码/测试一致；没有「已实现
却写成未实现」或相反的描述。

### 5.8 R-010 编排收敛

#### 5.8.1 现状

- `packaging/dsh/workflows/automation.workflow.js` 让代理在一次 `agent()` 调用里串联
  多个 CLI（如 E8–E9 四连调）；失败不可断点，代理漏调/错调会污染证据。
- E4/E8/E9 是 CLI 驱动，不是工具平面编排；DAG notes 已承认这一点。

#### 5.8.2 确定性 pipeline runner

新增 CLI `run-automation-pipeline`：

```bash
node --import tsx tools/atd/cli.ts run-automation-pipeline \
  --run-dir <run> --project <project> \
  --through <E1|E4|E-G2|E-G3|E10|E-G4|E-G5> \
  [--provider pytest-local|mock-pytest] [--code-root <dir>] \
  [--resume] --json
```

步骤与调用：

| 步骤 | 动作 | 产物/门禁 |
|---|---|---|
| `E1` | `derive-automation-design` → `select-experience` → E-G1 | `automation-design-ir`、`keyword-ir`、E-G1 |
| `E4` | `plan-automation` → `scaffold-automation`（读 environment-profile） | `automation-plan-ir`、`code-manifest`、骨架 |
| `E-G2` | `sync-automation-code` → `validate-code` → E-G2 | `code-validation-report`、E-G2 |
| `E-G3` | `preflight-execution` → `execute-automation` → `analyze-flakes` → E-G3 | `preflight-report`、`execution-report`、`flake-report`、E-G3 |
| `E10` | 失败归因 + `mine-experience`（候选） | `candidate-experience` |
| `E-G4` | `automation-review-input` → E-G4 | E-G4 |
| `E-G5` / `E-C-G5` | E-G5 或 E-C-G5 → `seal-automation-baseline` | E-G5/E-C-G5、基线 |

- 每一步幂等：已存在且哈希一致的产物不重写；`--resume` 从 `run.json.pipeline.current_step`
  继续。
- 任一门禁失败即停止，写 `run.json.pipeline` 的 `failed_step` 和 `blockers`；不继续后续步骤。
- 不调用模型；E5/E6 代码填充和 E11 评审仍是代理步骤，由工作流在 checkpoint 之间调用。

#### 5.8.3 工作流改造

`automation.workflow.js` 改为：

1. `pipeline --through E1`（工具平面）→ E-G1；
2. `pipeline --through E4`（工具平面）；
3. `agent(code-generator)` 填 E5/E6；
4. `pipeline --through E-G2`（工具平面）；
5. `pipeline --through E-G3`（工具平面，含 E8/E9）；
6. `agent(debugger)` 处理失败并调用 `pipeline --through E10`；
7. `agent(reviewer)` 写评审报告；
8. `pipeline --through E-G5`（工具平面，含封存）。

- **DSH 执行约束**：workflow 脚本只暴露 `agent()` / `phase()` 等，不能直接调用工具或 CLI。
  因此每个 checkpoint 保留一次 `agent()`，该代理**只调用一个**
  `atd_run_automation_pipeline --through ...`（或单个 `atd_check_automation_gate`），
  然后原样返回 JSON。验收口径是「单次代理调用不串联多个 CLI」，不是「总共只有两个代理」。
  若宿主未来支持直接工具调用，可去掉薄代理；本期不要求改宿主。
- DSH 注册 `atd_run_automation_pipeline` 工具；Claude Code `/automate` 使用同一 CLI 序列。
- `automation-change.workflow.js` 同理：确定性步骤走 `run-automation-change-pipeline`
  （或复用 `run-automation-pipeline --change --baseline-dir`），代理只处理受影响代码和评审。

#### 5.8.4 验收

- 每个 `--through` 可从任意 checkpoint 重跑，不重复写产物、不产生重复审计事件。
- 门禁失败时 `run.json.pipeline.failed_step` 正确，工作流停止。
- 工作流不再出现「一次代理调用串联多个 CLI」的步骤。
- CLI 与 DSH/Claude 入口行为一致。

## 6. 跨需求影响

| 区域 | 变更 |
|---|---|
| `schemas/` | 新增 `environment-profile-ir`、`automation-baseline-manifest`、`publish-record`、`candidate-experience`；扩展 `experience-context`、`automation-design-ir`、`code-manifest`、`automation-review-report` 的可选字段 |
| `tools/atd/` | 新增 `automation_validators.ts`、`automation_rules.ts`、`automation_experience.ts`、`automation_change_gate.ts`、`pipeline.ts`；扩展 `cli.ts`、`gate.ts`、`lifecycle.ts`、`experience.ts`、`automation_*` |
| `rules/global/` | 新增 16 条 `AUTO-*` 规则；项目层可覆盖 |
| `runtime/prompts/` | 4 个自动化提示词接入经验上下文与规则说明 |
| `runtime/profiles/` | 自动化 agent profile 增加 `experience-context` 输入 |
| `orchestration/dag/` | E3.5 启用；新增 E1.5/E10.5；E-G5/E-C 门禁落地；notes 更新 |
| `packaging/dsh/` | 新增 `atd_run_automation_pipeline`；工作流改为 checkpoint 调用 |
| `packaging/claude-code/` | `/automate` 使用 pipeline 序列；文档同步 |
| `evaluation/` | 新增 automation 黄金参考与 runner 分支 |
| `conformance/` | 新增自动化不变量 |
| `ROADMAP.md` / `README.md` / `docs/automation-commands.md` | 状态与命令同步 |

向后兼容：

- 没有 `capability_profile.automation` 的运行不加载 `AUTO-*` 规则、不读 environment
  profile、不执行 E-G5/E-C 门禁。
- 旧运行没有 `experience-context` / `pipeline` 字段时按现有路径执行。
- 新 schema 字段全部可选；不升 major。

## 7. 交付批次与验收

| 批次 | 需求 | 验收 |
|---|---|---|
| A 可信闭环 | R-003 → R-005 → R-007 | E-G5/E-C-G5、封存、发布可跑；E-C 五门禁可跑；黄金参考可复现 |
| B 知识与治理 | R-001、R-002 | AUTO 规则 shadow 一致并切 authoritative；经验候选→转正→检索闭环 |
| C 环境基础 | R-004 | profile schema/CLI/预检接入；无明文 secret |
| D 文档与收敛 | R-008、R-010 | 文档一致；pipeline 可断点续跑，工作流不再串联 CLI |

每批必须：

- `npm run typecheck`、`npm run test:atd`、console 测试通过；
- 至少一个确定性夹具覆盖新门禁/新命令；
- 不改变现有 A1–A9 / C1–C7 行为；
- 更新 `ROADMAP.md` 状态和设计/实施计划链接。

## 8. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 规则迁移改变门禁结果 | 高 | shadow + parity 测试；authoritative 前必须零差异 |
| 经验污染或经验当证据 | 高 | 只检索 active；候选人工转正；门禁不采信经验 |
| 发布覆盖目标仓库文件 | 高 | 默认不覆盖；`--force` 显式；先写临时文件再 rename；发布记录 |
| E-G5 条件与现有生命周期冲突 | 中 | automation 独立门禁映射；设计/变更路径不变；迁移测试 |
| 增量门禁把未受影响误报为已验证 | 中 | 未受影响只认 baseline 哈希，不认重跑 |
| 黄金参考依赖 Python | 中 | 默认 mock 契约层；真实层用 `ATD_E2E_PYTEST=1` 开启 |
| pipeline 与工作流双实现漂移 | 中 | 工作流只调用 pipeline CLI；不复制步骤逻辑 |

## 9. 留给实施者的决定

- `automation_validators.ts` 的代码解析方式：沿用现有词法扫描，或引入 tree-sitter WASM；
  设计不强制，但必须在 E-G2 报告中标注解析能力边界。
- `AUTO-*` 规则的具体阈值（弱断言在哪些风险层阻断）由实施者按现有 E-G4 语义决定。
- `pipeline` 的 checkpoint 字段命名与 `run.json` 版本迁移方式。
- `experiment` 候选经验的 `confidence` 计算细节。
- 黄金参考的 fixture 目录命名与 Python 包结构。
- `docs/automation-commands.md` 的生成方式：手写或从 CLI 元数据生成。

## 10. 总体验收

1. 自动化关闭时，现有测试、golden eval、conformance 结果不变。
2. E-G2/E-G3/E-G4 的每个 blocker 可追溯到 `rule_id`，规则可被项目覆盖。
3. 一个失败用例能产出候选经验，人工批准后下次检索命中；未批准不出现。
4. E-G5 / E-C-G5 对未评审、哈希不匹配、mock 证据（assurance scope）、未归因失败均阻断；
   封存后二次发布失败。
5. 发布默认不覆盖目标文件；`--force` 记录 `overwritten`；失败写 `publish_failed`。
6. environment profile 无明文 secret；fingerprint 稳定；预检能读 profile。
7. E-C-G1–E-C-G5 可独立运行；增量工作流在失败门禁处停止；E-C-G5 只封存新基线，
   不自动发布。
8. `run_golden_eval --kind automation` 可复现；contract reference 的 `verified=false`
   被显式标记；篡改任一哈希都会失败。
9. README/DAG notes/命令参考与代码一致；`ROADMAP.md` 状态更新。
10. `run-automation-pipeline` 可从任意 checkpoint 续跑；单次代理调用不串联多个 CLI。

## 11. 已确认与待确认口径

已确认（2026-12-05）：

| 口径 | 结论 |
|---|---|
| 增量发布 | E-C-G5 只封存新基线，不自动发布；发布仍是显式 `publish-automation-code` |
| AUTO 规则覆盖 | 全部可覆盖；项目须显式同 ID 覆盖并记录 reason，不能静默 `enabled: false` |
| 契约黄金 | 接受 `verified=false`；contract scope 只验证流水线，不声明保障；正式保障需 assurance scope |

仍按默认判断、可随时调整：

| ID | 问题 | 默认判断 |
|---|---|---|
| Q-101 | 发布方式是否只复制文件，不做 git 提交 | 是（D4） |
| Q-102 | 经验转正由谁批准，是否需要角色注册表 | 先按 OS 用户 + reviewer 字段，不接角色注册表 |
| Q-103 | `AUTO-*` 规则 shadow 持续多久 | 一个交付批次，parity 通过后切 authoritative |
| Q-104 | 黄金参考是否允许 CI 跳过 `pytest-local` | 是，默认契约层；真实层显式开启 |
