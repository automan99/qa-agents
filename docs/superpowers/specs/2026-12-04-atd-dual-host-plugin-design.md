# ATD 双宿主插件 —— 设计

日期：2026-12-04
状态：面向 M0 实施的草稿
范围：Claude Code 插件 + DeepSeek Harness (DSH) 插件，唯一核心

> 注：本文的产品定位与非目标（尤其 §1、§3 中“不生成也不执行测试代码”）已被
> `2026-12-07-atd-qa-harness-positioning-design.md` 取代；正文保留为历史记录。

## 1. 意图

构建一个可在两种宿主上运行的测试设计与变更保障插件：

- **Claude Code** —— 开发与交互式宿主。
- **DeepSeek Harness (DSH)** —— 生产宿主，Cordis 插件 + Standard Preset。

插件产出专业的验收测试设计文档、结构化 IR、可追溯性和质量门禁证据。它不生成也不执行测试代码。

## 2. 目标

- 一个统一业务核心，两个轻量运行时适配器。
- 确定性的状态记录（ID、schema 校验、可追溯性、覆盖率、门禁）放在工具中；LLM 只负责生成语义内容。
- 产物驱动协作；代理之间不共享完整对话。
- 两个宿主上的 DAG 语义一致：DSH 使用原生 Workflow，Claude Code 使用模拟调度器。
- 独立评审（G1–G5），带可机器检查的硬性阻塞项。
- 后续阶段支持增量变更，并复用同一套资产。

## 3. 非目标

- 生成或执行测试代码。
- 浏览器/App 自动化。
- 仅基于向量相似度的影响分析。
- 悄悄选定文档冲突中的一方。
- 覆盖已发布产物。
- 自动把生成的用例晋升到经验库。
- 把业务 DAG 硬编码进宿主工作流脚本。

## 4. 架构

```
Canonical Core
  schemas · rules · methods · skills · prompts · DAG · artifact protocol
        |
ATD Tool Plane (deterministic)
  init · parse · validate · rules · group · merge · traceability · gate
  render · publish · audit · checkpoint
        |
  +-----+---------------------+
  |                           |
Claude Code Adapter        DSH / Cordis Adapter
commands · agents          preset · providers
skills · hooks · MCP       hooks · workflows · subagents
  |                           |
dist/claude-code           dist/dsh
```

架构规则：

1. 主机特定代码只能放在 `runtime/adapters/*` 和 `packaging/*`。
2. `core/` 不得导入或引用宿主 API。
3. 代理引用稳定的 Tool Contract，而不是宿主工具名。
4. DAG 定义是业务数据；适配器负责转换它们。
5. 生成的宿主包从核心源构建，绝不手工编辑。

## 5. 核心层与适配器

| 关注点 | 核心层 | Claude Code 适配器 | DSH 适配器 |
|---|---|---|---|
| Schema / 产物 | 全部 | 无 | 无 |
| 规则 / 方法 | 全部 | 无 | 无 |
| 技能内容 | 全部（通用 Markdown 子集） | 原生 `skills/` | `ctx.skills` provider（`skill-filesystem` / `tool-skill` 或自定义） |
| 代理 profile | `runtime/profiles/*.yaml` | 渲染为 `agents/*.md` | 渲染为 agent preset / subagent 配置 |
| 业务 DAG | `orchestration/dag/*.yaml` | `scheduler.py` 计划 + 命令执行手册 | 生成的 Workflow YAML |
| 确定性工具 | Tool Contract | MCP server（`.mcp.json`）或 CLI | Tool provider / MCP |
| Hook | 审计/校验事件契约 | `hooks/hooks.json` | 宿主事件（`agent/pre-step`、`tools/post-execute`、`agent/session-start`） |
| 上下文 | 产物协议 + 阶段检查点 | 子代理隔离 + 宿主压缩 | 子代理会话 + 压缩处理 |
| 打包 | — | `.claude-plugin/plugin.json` | Cordis 插件 + preset |
| 能力 | 统一注册表 schema | `capabilities/claude-code.json` | `capabilities/dsh.json` |

## 6. 工具平面契约（M0 + 目标）

稳定工具名，通过 `tools/atd/tool_contract.json` 进行版本管理：

```
atd.init_run            atd.parse_docs          atd.validate
atd.select_rules        atd.check_rules         atd.group_modules
atd.merge_cases         atd.build_traceability  atd.check_gate
atd.render_doc          atd.publish_baseline    atd.audit
atd.context_checkpoint
```

M0 实现 CLI 形式，除 `jsonschema`（已可用）外不依赖外部 Python 包。M1 把同一实现包装为 Claude Code 的 MCP 以及等价的 DSH 工具提供方。

规则：

- ID、可追溯性边、覆盖率数据、门禁结果和已发布基线，只有工具能写。
- 对于相同输入，工具输出是确定性的。
- 工具 schema 和响应形状与宿主无关。

## 7. 工作流

### 7.1 首次设计

```
A1 requirement-analyzer
  → requirement-ir, business-rule-ir, design-ir, interface-ir,
    requirement-quality-report, conflict-ir
  → (A2 experience-retriever ∥ A3 test-strategist preparation)
  → A3 strategy confirmation
  → A4 test-modeler
  → A5 test-point-designer
  → (A6 module-case-designer × N ∥ A7 risk-explorer)
  → A8 independent-reviewer (G4)
  → document-assembler (G5)
```

### 7.2 变更（后续阶段）

```
ingestion → document diff → semantic diff → change IR → impact analysis
→ change planning → incremental generation → regression review
→ quality gate → new baseline
```

### 7.3 DAG 映射

| DAG 语义 | Claude Code | DSH |
|---|---|---|
| 阶段任务 | 命令执行手册 + subagent | Workflow Task |
| 模块并行分发 | 并行 Agent 调用 | Parallel 节点 |
| 门禁失败 | scheduler 分支 | Condition 节点 |
| 修复循环（最多 2 轮） | 命令执行手册中的循环 | Loop 节点 |
| 用例合并 / 装配 | 工具调用 | Merge 节点 |
| 冲突确认 / 发布 | 用户交互 | Human Approval 节点 |

一致性：把两种执行计划规范化为同一张图，并比较依赖、并行组、门禁和循环边界。

## 8. 代理

Profile 是统一 YAML（与架构文档 §7.4 对齐），并按宿主渲染。M0 只包含 `requirement-analyzer`；M1 增加其余角色名单。

工具权限遵循最小权限：分析器和设计器读取输入并写草稿产物；评审员只能写评审报告；任何子代理都不能访问网络；确定性工具通过工具平面调用。

## 9. 产物与门禁

产物外层字段：`artifact_id`、`artifact_type`、`schema_version`、
`project_id`、`task_id`、`source_refs`、`created_by`、`created_at`、`version`、
`content_hash`、`status`、`quality_status`、`lineage`、`supersedes`。

状态机：

```
DRAFT → VALIDATING → REVIEW_PENDING → APPROVED → PUBLISHED
                                                  ↓
                                    SUPERSEDED / DEPRECATED
```

只有工具可以迁移状态。已发布产物不可变；变更通过 `supersedes` 创建新版本。

质量门禁：

- G1 需求质量：完整性、歧义识别、规则清晰度、验收标准、冲突。
- G2 策略质量：范围、风险、方法适用性、理由。
- G3 测试点质量：覆盖率、边界、异常、权限、状态、跨模块。
- G4 用例质量：前置条件、数据、步骤、可判定预期结果、重复、证据。
- G5 文档质量：可追溯性、覆盖率矩阵、待定项、版本和变更记录。

硬性阻塞项不能被总分豁免。G4 使用 100 分评分表（可追溯 20 / 覆盖 25 / 方法 20 / 可执行 20 / 风险 10 / 文档 5）。修复最多两轮；未解决项转人工。

## 10. 仓库布局

```
core/                        与宿主无关的执行手册和策略
runtime/contracts/           与宿主无关的运行时契约
runtime/profiles/            核心代理 profile
runtime/capabilities/        各宿主能力注册表
runtime/adapters/{claude-code,dsh}/
orchestration/dag/           业务 DAG 定义
tools/atd/                   确定性工具平面（CLI，后续 MCP）
schemas/                     JSON Schema
skills/                      过程性技能及注册表
methods/                     方法知识资产
rules/                       global/domain/project/user 规则
experience/                  经验资产
packaging/{claude-code,dsh}  宿主打包模板
conformance/                 跨宿主夹具和不变量
evaluation/                  黄金数据集和评估测试台
build.py                     生成 dist/claude-code 和 dist/dsh
versions.lock                版本矩阵
```

## 11. 双宿主验收

每个里程碑都必须在两个宿主上通过：

1. 同一夹具产出 schema 合法、可追溯性闭合的产物。
2. 规范化后的 DAG 图等价。
3. 对于相同输入，确定性工具返回相同输出。
4. 技能按需加载；子代理上下文隔离成立。
5. 门禁该拦就拦，修复循环能跑，运行中断后还能接着恢复。
6. 版本锁定；发布前适配器契约测试通过。

## 12. 阶段划分

- **M0** —— 核心 schema + 工具平面 CLI + 一个代理 + 一个技能 + 一条规则；
  Claude Code 包端到端运行 A1 阶段；DSH 包骨架附冒烟清单，等待 DSH 插件规范；在条件允许时，于两个宿主上验证一致性夹具 FX-001。
- **M1** —— 在两个宿主上完成首次设计，包括测试建模、经验检索、模块并行和文档装配。
- **M2** —— 在两个宿主上支持变更和增量生成。
- **M3** —— 黄金数据集评估、技能/代理评估、经验挖掘器、双宿主基准。

## 13. 待确认问题

- DSH 的确切版本和 profile（web/cli/headless）。
- Cordis 插件 manifest、Standard Preset、provider 注册、rank 语义。
- DSH Workflow YAML schema 以及 Condition/Loop/Human Approval 语义。
- 宿主 hook 名称、优先级和阻塞行为。
- DSH 是直接支持 MCP，还是需要 Tool provider shim。
- 上下文压缩行为，以及 PreCompact 的等价机制。
- 官方扩展 cookbook 和一个最小示例插件。

在这些问题确认之前，DSH 适配器是契约骨架，而不是可安装的发布版本。

## 14. 关键决策

- 唯一核心；适配器轻量且自动生成。
- 所有状态记录只由确定性工具完成。
- DAG 是业务数据；执行方式因宿主而异。
- 产物是代理之间唯一的通信总线。
- 评审员在独立、只读的上下文中运行。
- 已发布产物和基线不可变。
- 宿主版本、schema、技能、profile 和适配器一起锁定版本。
