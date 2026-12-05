# ATD 路线图与需求台账

> 维护方式：你直接提需求，我分配 `R-xxx` 并追加到台账；**先记录，不立即设计**。
> 需求进入「已排期」后，我再产出设计文档（`docs/superpowers/specs/`）和实施计划
> （`docs/superpowers/plans/`），然后开发实现。
>
> 最后更新：2026-12-06

## 状态与优先级

| 状态 | 含义 |
|---|---|
| 待评估 | 已记录，范围、方案、依赖未定 |
| 已排期 | 已确认要做，进入某个交付批次，尚未开始 |
| 进行中 | 已有设计/计划，正在实现 |
| 已完成 | 代码、测试、文档已落地 |
| 暂缓 | 依赖外部环境、决策或上游需求 |
| 已取消 | 明确不做，保留记录 |

| 优先级 | 含义 |
|---|---|
| P0 | 正确性或可用性阻断，必须尽快处理 |
| P1 | 核心缺口，近期交付 |
| P2 | 增强项，按批次穿插 |
| P3 | 想法/观察项，暂不承诺 |

## 一、当前基线（已完成）

| 能力 | 状态 | 说明 |
|---|---|---|
| 首次设计 A1–A9 / G1–G5 | 已完成 | 需求、策略、测试点、用例、评审、文档装配 |
| 变更流水线 C1–C7 / C-G4 | 已完成 | 文档差异、影响分析、增量用例、回归评审、新基线 |
| v2 覆盖义务与九项质量标准 | 已完成 | 义务台账、处置/豁免、双推导独立评审 |
| 人在环评审（HITL） | 已完成 | 四阶段可配，默认只启用 `cases` |
| 自动化 E1–E12 / E-G1–E-G5 | 已完成 | 设计、规划、骨架、代码生成、静态校验、预检、执行、归因、评审、封存/发布门禁 |
| 执行 provider | 已完成 | `pytest-local` 与 `mock-pytest`；仅 `common` 场景 |
| Case YAML v2 导入/导出、legacy 映射 | 已完成 | 单向导入、`import-report-ir`、`legacy-yaml` profile |
| 自动化增量 change-set / plan / scaffold | 已完成 | 只重生成受影响用例，保留未变哈希 |
| 增量门禁 E-C-G1–E-C-G5 | 已完成 | 基线可复核、增量代码/执行/评审，以及只封存不自动发布的 E-C-G5 |
| 控制台自动化视图 | 部分 | 执行、预检、flake、评审、变更已有；设计/规划/代码清单/三层覆盖暂无专用视图 |
| E12 / E-G5 封存与发布 | 已完成 | E-G5/E-C-G5 计算与封存；发布为显式 `publish-automation-code`（仅复制，不自动写目标仓库） |
| `environment-profile-ir`（E3.5） | 未实现 | DAG 中标记 pending |
| `lingce-pytest`、browser/mcp/desktop | 未实现 | 需要真实执行环境与 `automation-session` |

## 二、需求台账

| ID | 主题 | 需求（要解决什么） | 优先级 | 状态 | 依赖 | 验收标准 |
|---|---|---|---|---|---|---|
| R-001 | 自动化规则治理 | 把 `validate-code` / `automation-review` 中硬编码的检测项迁成可加载、可作用域选择的 `AUTO-*` 规则族，接入现有 rules 引擎 | P1 | 待评估 | 无 | 规则可加载/校验/按项目覆盖并记录 reason；E-G2/E-G4 结果可追溯到 rule ID；现有自动化测试不回归 |
| R-002 | 经验闭环 | 在自动化设计、代码生成、失败归因三个点接入经验检索与挖掘，产出 `candidate` 经验，人工转正后才可复用 | P1 | 待评估 | 无 | E1 产出经验上下文；E5/E6 读取；E10 产出候选经验；存在「候选→人工批准→下次命中」的端到端用例 |
| R-003 | 发布闭环 | 实现 E12 / E-G5：产物封存、生命周期迁移、`publish-automation-code`，发布前目标仓库不变 | P1 | 已完成 | E-G4（已完成） | E-G5 可计算；发布后目标哈希可复核；`verify-lifecycle` 通过；发布前目标仓库无变化 |
| R-004 | 环境档案 | 新增 `environment-profile-ir` 与 E3.5 接入，环境/测试床/凭据统一建模，秘密只引用 | P1 | 待排期 | 无 | schema + CLI 落地；预检读取 profile；无明文 secret；redact 阻断生效 |
| R-005 | 增量门禁 | 把 E-C-G1–E-C-G4 落成独立门禁，并让 `automation-change` 工作流按门禁阻断/续跑 | P1 | 已完成 | change-set / incremental plan（已完成） | 四个 E-C 门禁可单独运行；未受影响用例有基线哈希证明；工作流在门禁失败时停止 |
| R-006 | 真实场景 | 实现 `lingce-pytest` 与 `automation-session`，打通 browser / mcp / desktop 至少一个真实场景 | P2 | 已取消 | R-004；真实执行环境 | 不做；保留 `common` + `pytest-local` |
| R-007 | 自动化黄金参考 | 新增最小自动化黄金运行（1 模块、5–10 条用例、`pytest-local`），并加入 conformance 不变量 | P1 | 已完成 | E1–E4（已完成） | 参考运行可复现；产物哈希封存；`run_golden_eval` 支持自动化剖面 |
| R-008 | 文档同步 | 修正 README 中「未实现 pytest 执行」等过期描述，统一未实现清单与 DAG notes | P2 | 待评估 | 无 | README、DAG notes、代码/测试状态一致；链接本台账 |
| R-009 | 控制台补全 | 为 `automation-design-ir`、`automation-plan-ir`、`keyword-ir`、`code-manifest`、`automation-coverage-ir` 增加人话视图，并提供三层覆盖总览 | P2 | 已取消 | 产物已存在 | 不做；保留现有执行/预检/flake/评审/变更视图，其余走原始 JSON |
| R-010 | 编排收敛 | 把 E4/E8/E9 从 CLI 驱动收敛进工作流与工具平面，统一入口可端到端执行 automation / automation-change | P2 | 待评估 | R-005 | 同一入口可跑完 E1–E11；失败在门禁处停止；不再依赖手工 CLI 串接 |
| R-011 | E-G3 assurance mock 守卫 | E-G3 目前直通 `--allow-mock`，在 `run.json.assurance_scope=assurance` 时仍可放行 mock；后续应像 E-C-G3/E-G5 一样按 `run.json.assurance_scope` 阻断 | P1 | 待评估 | 无 | assurance 运行即使传 `--allow-mock` 也阻断 mock，contract 运行允许；补回归测试 |

## 三、建议交付批次

批次可调整；依赖关系比顺序更重要。

| 批次 | 内容 | 目的 |
|---|---|---|
| A. 可信闭环 | R-003 → R-005 → R-007 | 让「验证过」的代码能交付、增量能回归、黄金能防回归 |
| B. 知识与治理 | R-001、R-002（可并行） | 让自动化可治理、可积累，而不是每次都从零生成 |
| C. 环境基础 | R-004 | 为后续真实场景预留统一环境建模（R-006 已取消） |
| D. 文档与收敛 | R-008、R-010 | 文档同步与编排收尾（R-009 已取消），可穿插进行 |

建议先做 **批次 A**：E1–E11 已经能跑，但「验证完怎么交付、变更怎么回归」还没闭环；补完后自动化才是可交付能力。批次 B 与 A 独立，可并行启动。

## 四、重点需求边界

### R-001 自动化规则治理

- 做：新增 `AUTO-CODE-*`、`AUTO-EXEC-*`、`AUTO-REVIEW-*` 规则；复用 `rules/` 的 global/domain/project 分层与选择逻辑。
- 不做：不把设计侧 `QA-CASE-*` 硬套到自动化；不让代理自报规则结论。
- 边界：规则只是约束来源，门禁结果仍由工具平面计算。

### R-002 经验闭环

- 做：E1 检索缺陷模式/测试模式；E5/E6 生成时参考；E10 调试后产出候选经验。
- 不做：不把经验当执行证据；不自动发布候选；不复制历史用例。
- 边界：经验只影响生成和调试建议，`verified` 仍只来自执行报告。

### R-003 发布闭环

- 做：E-G5、封存、生命周期迁移、发布记录、目标哈希复核。
- 不做：本期不移植 cospowers 的 git 入库流程；发布方式需先确认（复制 vs 提交）。
- 边界：发布前目标仓库不变；发布失败不回滚已验证产物，但基线标记 `publish_failed`。

### R-004 环境档案

- 做：`environment-profile-ir` schema、CLI、E3.5 接入、秘密引用解析。
- 不做：不在 IR 或日志中写明文 secret。
- 边界：ATD 的 profile 是权威源；lingce 配置只作为投影，不回读覆盖。

### R-005 增量门禁

- 做：E-C-G1–E-C-G4 独立门禁；增量执行只跑受影响用例。
- 不做：不把「未受影响」误报成「已验证」。
- 边界：未受影响用例必须有基线哈希证明，而不是重跑。

## 五、需求提交模板

直接在会话里说即可，最少给一句话目标。我会补齐下面字段：

```text
目标：
为什么：
范围（做 / 不做）：
验收标准：
优先级 / 依赖：
```

默认规则：

- 未指定优先级时先记 P2、状态「待评估」。
- 需求不明确时只记录，不自行扩大范围。
- 同一需求变更时追加决策记录，不改写历史行。

## 六、未决问题

| ID | 问题 | 影响需求 | 状态 | 结论 |
|---|---|---|---|---|
| Q-001 | 经验候选转正由谁批准、走 decision 还是评审 | R-002 | 待定 | — |
| Q-002 | 发布到目标仓库是复制还是 git 提交 | R-003 | 已决 | 仅复制：`publish-automation-code` 按封存基线复制到 `--target-root`，不做 git 提交（R-003 已完成） |
| Q-003 | 自动化规则放 global 还是项目作用域 | R-001 | 待定 | — |
| Q-004 | 是否引入容器/远程 provider 作为强沙箱 | R-006 | 待定 | — |
| Q-005 | 控制台是否允许触发重跑/发布，还是只读 | R-009 | 待定 | — |

## 七、相关文档

- 自动化保障设计：`docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md`
- 实施计划目录：`docs/superpowers/plans/`
- 自动化 DAG：`orchestration/dag/automation.yaml`、`orchestration/dag/automation-change.yaml`
- 本文件只负责需求与排期，不替代设计文档和实施计划。

## 八、决策记录

| 日期 | 决策 | 影响 | 说明 |
|---|---|---|---|
| 2026-12-05 | `R-006` 真实场景不做 | R-006 已取消 | 暂不投入 `lingce-pytest` / browser / mcp / desktop；保留 `common` + `pytest-local` |
| 2026-12-05 | `R-009` 控制台补全不做 | R-009 已取消 | 现有执行/预检/flake/评审/变更视图保留，其余继续走原始 JSON |
| 2026-12-05 | 其余 8 条纳入设计 | R-001–R-005、R-007、R-008、R-010 | 设计文档：`docs/superpowers/specs/2026-12-05-atd-automation-gap-closure-design.md` |
| 2026-12-05 | 增量发布只封存，不自动发布 | R-003 / R-005 | E-C-G5 只封存新基线；发布仍是显式 `publish-automation-code` |
| 2026-12-05 | AUTO 规则全部可覆盖 | R-001 | 项目须显式同 ID 覆盖并记录 reason，不能静默 `enabled: false` |
| 2026-12-05 | 契约黄金接受 `verified=false` | R-007 | contract scope 只验证流水线；正式保障需 assurance scope |
| 2026-12-06 | 批次 A 交付完成 | R-003 / R-005 / R-007 已完成 | E-G5/E-C-G5、封存与显式发布、增量门禁 E-C-G1–E-C-G5、自动化黄金参考与 conformance 不变量均已落地；`pytest-local` 执行与 E-G3 已实现 |
| 2026-12-06 | E-G3 assurance mock 守卫缺口转为后续项 | R-011（批次 A 之外） | E-G3 直通 `--allow-mock`，`assurance_scope=assurance` 时仍可放行 mock；后续按 `run.json.assurance_scope` 收口并补回归测试 |
