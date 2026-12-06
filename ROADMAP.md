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

> **2026-12-06 最终评审**：批次 A 的实现已提交，但整分支评审结论为 **不可合并**。正常入口无法启用 automation、缺少生产审批路径、`--gate` 可绕过门禁、增量工作流并非增量，另有覆盖证据/发布/路径等 Important。R-003/R-005/R-007 转为「进行中」，由批次 A.1（R-012–R-025）关闭。
>
> **2026-12-06 批次 A.1 完成**：R-012–R-025 全部关闭；真实 `init-run → derive → gates → 审批 → E-G5 → seal → publish → verify-lifecycle` 端到端测试通过，R-003/R-005/R-007 随之转为「已完成」。增量 fresh run 改由生产种子从封存基线复制保留代码与清单，不再依赖测试手工复制。

## 二、需求台账

| ID | 主题 | 需求（要解决什么） | 优先级 | 状态 | 依赖 | 验收标准 |
|---|---|---|---|---|---|---|
| R-001 | 自动化规则治理 | 把 `validate-code` / `automation-review` 中硬编码的检测项迁成可加载、可作用域选择的 `AUTO-*` 规则族，接入现有 rules 引擎 | P1 | 待评估 | 无 | 规则可加载/校验/按项目覆盖并记录 reason；E-G2/E-G4 结果可追溯到 rule ID；现有自动化测试不回归 |
| R-002 | 经验闭环 | 在自动化设计、代码生成、失败归因三个点接入经验检索与挖掘，产出 `candidate` 经验，人工转正后才可复用 | P1 | 待评估 | 无 | E1 产出经验上下文；E5/E6 读取；E10 产出候选经验；存在「候选→人工批准→下次命中」的端到端用例 |
| R-003 | 发布闭环 | 实现 E12 / E-G5：产物封存、生命周期迁移、`publish-automation-code`，发布前目标仓库不变 | P1 | 已完成 | E-G4（已完成） | E-G5 可计算；发布后目标哈希可复核；`verify-lifecycle` 通过；发布前目标仓库无变化；最终评审 Critical 待 A.1 关闭 |
| R-004 | 环境档案 | 新增 `environment-profile-ir` 与 E3.5 接入，环境/测试床/凭据统一建模，秘密只引用 | P1 | 待排期 | 无 | schema + CLI 落地；预检读取 profile；无明文 secret；redact 阻断生效 |
| R-005 | 增量门禁 | 把 E-C-G1–E-C-G4 落成独立门禁，并让 `automation-change` 工作流按门禁阻断/续跑 | P1 | 已完成 | change-set / incremental plan（已完成） | 四个 E-C 门禁可单独运行；未受影响用例有基线哈希证明；工作流在门禁失败时停止；最终评审 Critical 待 A.1 关闭 |
| R-006 | 真实场景 | 实现 `lingce-pytest` 与 `automation-session`，打通 browser / mcp / desktop 至少一个真实场景 | P2 | 已取消 | R-004；真实执行环境 | 不做；保留 `common` + `pytest-local` |
| R-007 | 自动化黄金参考 | 新增最小自动化黄金运行（1 模块、5–10 条用例、`pytest-local`），并加入 conformance 不变量 | P1 | 已完成 | E1–E4（已完成） | 参考运行可复现；产物哈希封存；`run_golden_eval` 支持自动化剖面；最终评审 Important 待 A.1 关闭 |
| R-008 | 文档同步 | 修正 README 中「未实现 pytest 执行」等过期描述，统一未实现清单与 DAG notes | P2 | 待评估 | 无 | README、DAG notes、代码/测试状态一致；链接本台账 |
| R-009 | 控制台补全 | 为 `automation-design-ir`、`automation-plan-ir`、`keyword-ir`、`code-manifest`、`automation-coverage-ir` 增加人话视图，并提供三层覆盖总览 | P2 | 已取消 | 产物已存在 | 不做；保留现有执行/预检/flake/评审/变更视图，其余走原始 JSON |
| R-010 | 编排收敛 | 把 E4/E8/E9 从 CLI 驱动收敛进工作流与工具平面，统一入口可端到端执行 automation / automation-change | P2 | 待评估 | R-005 | 同一入口可跑完 E1–E11；失败在门禁处停止；不再依赖手工 CLI 串接 |
| R-011 | E-G3 assurance mock 守卫 | E-G3 目前直通 `--allow-mock`，在 `run.json.assurance_scope=assurance` 时仍可放行 mock；后续应像 E-C-G3/E-G5 一样按 `run.json.assurance_scope` 阻断 | P1 | 待评估 | 无 | assurance 运行即使传 `--allow-mock` 也阻断 mock，contract 运行允许；补回归测试 |
| R-012 | 自动化入口与 profile | 正常入口必须能启用 automation：`init-run` 在 `off` 时不写 profile；DSH `atd_init_run` 暴露 automation/scope；Run Router / `plan-workflow` 写入 profile；已有自动化产物时不允许降级 | P0 | 已完成 | R-003 | 从 `init-run --automation full` 到 E-G5 的真实链路可跑；`automation_not_enabled` 不再阻断正常入口 |
| R-013 | 自动化产物审批 | 新增生产级 `approve-automation-artifacts`（或等价），按 owning module 哈希口径和正确顺序批准 code-manifest/execution/coverage/review；禁止测试直改 status | P0 | 已完成 | R-012 | 真实 lifecycle 路径可批准；review input hash 保持稳定；E-G5/E-C-G5 可过；测试不再伪造 `approved` |
| R-014 | 生命周期门禁防绕过 | 限制 `transition-artifact --gate` 的允许值，按产物/阶段/profile 校验；自动化产物拒绝设计门禁；已有自动化产物时冻结或要求人工批准 profile | P0 | 已完成 | R-012 | 用 G4/C-G4 批准 automation 产物被拒绝；profile 不能静默降级；回归测试覆盖 |
| R-015 | 增量执行与覆盖 | `execute-automation` 支持增量计划，只跑 affected 用例；E-C-G4 覆盖检查收窄到 affected 义务，或合并基线覆盖 | P0 | 已完成 | R-005 | 只执行 affected 的增量运行通过 E-C-G3/E-C-G4；每用例独立义务的测试通过 |
| R-016 | assurance 代码状态 | assurance scope 下每个计划代码文件必须 `validated`/`verified` 且非 stub；实现状态迁移 | P1 | 已完成 | R-013 | P3 stub 不能封存 assurance 基线；contract 例外显式 |
| R-017 | 覆盖证据锚定 | E-G5 只接受合法 waiver/manual 证据；校验 summary 与明细、coverage `content_hash`/`source_refs`；与 execution/manifest 绑定 | P1 | 已完成 | R-016 | 伪造/空 obligations、`covered` 冒充 waiver 均阻断；summary 不一致阻断 |
| R-018 | 增量门禁链新鲜度 | E-C-G5 校验 E-C-G1–G4 的输入哈希/当前 change-set/manifest/baseline，拒绝陈旧链 | P1 | 已完成 | R-015 | 改动 preserved 文件或 change set 后旧 gate pass 不再能封存 |
| R-019 | publish record 兼容 | `publish-record.json` 加入 ancillary 或补完整 lifecycle 封套，`verify-lifecycle` 通过 | P1 | 已完成 | R-003 | 发布后 `verify-lifecycle` 无未知状态错误；publish→verify 测试 |
| R-020 | contract 发布守卫 | publish record 暴露 assurance scope/open；默认阻断 contract 基线，除非显式 `--allow-contract` | P1 | 已完成 | R-019 | contract 基线默认拒绝发布；显式允许时记录 scope/open |
| R-021 | baseline manifest 路径 | golden eval/conformance 支持 `--baseline-dir` 或从 run 解析基线，不再假设 manifest 在 run 目录 | P1 | 已完成 | R-007 | 生产封存 run 可直接评估/conformance；参考 run 仍通过 |
| R-022 | 路径包含检查 | 所有 baseline manifest 消费方拒绝绝对路径/`..`，复用 `isWithin` | P1 | 已完成 | R-021 | 构造 `../` 条目被拒绝；正常基线不回归 |
| R-023 | change-set 数组校验 | `cases.added/changed` 非数组时 `invalid_change_set`，不得静默收窄 | P1 | 已完成 | R-015 | malformed change set 阻断 E-C-G3/G4；补测试 |
| R-024 | 真实端到端测试 | `init-run → derive → gates → 审批 → E-G5 → seal → publish → verify-lifecycle`，禁止直改 status | P1 | 已完成 | R-012–R-020 | 一条真实链路测试通过；不使用 fixture 伪造 `approved` |
| R-025 | DAG/文档一致 | 修正 `automation.yaml`/workflow 中「E-G5/发布未实现」、E-C-G5 节点、workflow meta phases 等过期描述 | P2 | 已完成 | R-012–R-024 | DAG notes、meta、README 与代码一致 |
| R-026 | 自动化实现统一 | 以 A.1 分支为自动化 canonical，退役 main 的并行模块（旧 `automation_change_gates` / `automation_baseline` / `automation_publish` 实现），统一模块与 schema | P0 | 已完成 | A.1 分支 | 只保留一套自动化实现；无重复模块；全链路测试通过 |
| R-027 | 保留 main 非重叠能力 | 保留 main 的 `environment_profile`、`case_set_manifest`、`keyword_registry`、console workbench/product | P0 | 已完成 | 无 | 这些能力在整合后仍可用；console 测试通过 |
| R-028 | CLI/schema/工具注册整合 | 合并两套 CLI 命令、schema（`publish-record-ir` vs `publish-record`、`automation-baseline-ir` vs `automation-baseline-manifest`）和 DSH 工具表/计数 | P0 | 已完成 | R-026 | 命令无重复/无缺失；`test_dsh_tool_count` 通过；schema 兼容 |
| R-029 | conformance 合并 | 把 main 的 `automation_invariants` 与 A.1 的 `run_conformance` 自动化分支合成一条权威路径 | P1 | 已完成 | R-026 | AUTO-001 conformance pass；检查不重复、不互相矛盾 |
| R-030 | main 工作树治理 | 整合前由 main 所有者提交/清理未提交的 console workbench / `versions.lock` 改动 | P0 | 已完成 | 无 | main worktree clean；整合分支从干净 commit 开始 |
| R-031 | 合入 main 全链路复验 | 在整合分支跑全量、E2E、conformance、golden、console 测试，再合入 main | P0 | 已完成 | R-026–R-030 | 全绿；真实 E2E；console 构建/测试通过；最终评审 clean |

## 三、建议交付批次

批次可调整；依赖关系比顺序更重要。

| 批次 | 内容 | 目的 |
|---|---|---|
| A. 可信闭环 | R-003 → R-005 → R-007 | 让「验证过」的代码能交付、增量能回归、黄金能防回归 |
| B. 知识与治理 | R-001、R-002（可并行） | 让自动化可治理、可积累，而不是每次都从零生成 |
| C. 环境基础 | R-004 | 为后续真实场景预留统一环境建模（R-006 已取消） |
| D. 文档与收敛 | R-008、R-010 | 文档同步与编排收尾（R-009 已取消），可穿插进行 |
| A.1 可信闭环修复 | R-012–R-024（R-025 可穿插） | 关闭最终评审的 4 Critical + 12 Important，使批次 A 的真实产品路径可合并 |
| A.2 main 整合 | R-026–R-031 | 把 A.1 的自动化 canonical 与 main 的并行自动化/控制台能力合成一条可合入 main 的实现 |

> 批次 A.1 必须先于任何「批次 A 已完成」的对外声明；A.1 通过真实 `init-run → … → publish → verify-lifecycle` 端到端测试后才可合并。**2026-12-06：A.1 已通过该端到端测试；但 main 上存在并行的自动化/控制台实现，直接合并产生 20+ 冲突，合并已中止。需先做 A.2 整合，A.1 才可合入 main。**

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

### R-012 自动化入口与 profile

- 做：`init-run --automation off` 不写 profile；`auto|full` 写启用 profile；DSH `atd_init_run` 暴露 automation/scope；Run Router / `plan-workflow` 在自动化步骤前写入 profile。
- 不做：不在 `off` 时写一个 disabled profile；不在已有自动化产物时静默降级。
- 边界：profile 仍是 run 级能力剖面，不改变设计/变更 DAG。

### R-013 自动化产物审批

- 做：新增生产级审批命令，按 owning module 哈希口径批准 `code-manifest`、`execution-report-ir`、`automation-coverage-ir`、`automation-review-report`；在工作流中强制「先批准执行/清单，再写评审，再批准评审/覆盖」。
- 不做：不用通用 `computeContentHash` 重封存自动化产物；不让测试直接改 `status: approved`。
- 边界：评审 input hash 在审批后保持稳定；E-G5/E-C-G5 只消费已批准产物。

### R-014 生命周期门禁防绕过

- 做：`transition-artifact --gate` 限制允许值；按产物类型/阶段/profile scope 校验；自动化产物拒绝设计门禁；已有自动化产物时冻结 profile 或要求人工批准。
- 不做：不保留任意 gate 覆盖；不允许用设计 G4/C-G4 批准/发布自动化产物。
- 边界：设计/变更既有门禁映射不变。

### R-015 增量执行与覆盖

- 做：`execute-automation`（或新命令）读取 `automation-plan-incremental-ir.json`，只执行 affected 用例；E-C-G4 的覆盖检查收窄到 affected 义务，或合并基线覆盖补全未受影响义务。
- 不做：不让增量工作流执行完整 plan；不把未受影响义务当成 affected 失败。
- 边界：未受影响用例仍只以基线哈希证明，不重跑。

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
| 2026-12-06 | 批次 A 实现已提交（随后被最终评审阻断） | R-003 / R-005 / R-007 | E-G5/E-C-G5、封存与显式发布、增量门禁 E-C-G1–E-C-G5、自动化黄金参考与 conformance 不变量均已落地；但最终评审为不可合并 |
| 2026-12-06 | 批次 A 最终评审：不可合并 | R-003/R-005/R-007 转为进行中；A.1 范围 R-012–R-025 | 4 Critical：正常入口无法启用 automation；无生产审批路径；`--gate` 可绕过；增量工作流非增量。另有覆盖证据/发布/路径等 12 Important |
| 2026-12-06 | E-G3 assurance mock 守卫缺口转为后续项 | R-011（批次 A 之外） | E-G3 直通 `--allow-mock`，`assurance_scope=assurance` 时仍可放行 mock；后续按 `run.json.assurance_scope` 收口并补回归测试 |
| 2026-12-06 | 批次 A.1 修复完成，批次 A 可合并 | R-003/R-005/R-007、R-012–R-025 已完成 | 生产入口/profile、自动化审批、门禁防绕过、增量执行与生产种子、发布守卫/拒绝审计、路径包含、DAG/文档一致均落地；R-024 真实 E2E（含 `verifyLifecycle({ baselineDir })`）通过 |
| 2026-12-06 | A.1 最终评审通过；本地合并 main 冲突中止 | R-026–R-031；main 改动已恢复 | main 有并行的 `automation_baseline`/`automation_publish`/`automation_change_gates` 与 console workbench；A.1 分支 `fix/hitl-low-risk` @ `0e43129` 保留，未合并、未推送 |
| 2026-12-06 | A.2：以 A.1 为自动化 canonical | R-026–R-031 | 保留 main 的 `environment_profile`/`case_set_manifest`/`keyword_registry`/console；统一模块、schema、CLI 与工具注册 |
| 2026-12-06 | A.2 整合完成，全链路通过 | R-026–R-031 已完成 | 自动化仅保留 A.1 一套实现；E2E、conformance AUTO-001、golden AUTO-001、全量 `test:atd`、console/web 测试与构建均通过；发布保持显式 `publish-automation-code` CLI |
