# ATD QA 测试 Agent Harness 定位与术语设计

日期：2026-12-07
状态：方向已确认，待实施计划
范围：调整 ATD 的产品定位、术语体系与最终报告命名，使产品身份从"验收测试设计"扩展为"端到端 QA 测试 agent harness"。不改变流水线语义、门禁编号、既有运行格式和核心 schema 字段。

## 1. 背景与意图

ATD 目前把自己描述成"验收测试设计与变更保障插件"：

- `README.md:1-5` 首段与定位句；
- `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md` §1/§3 明确写"不生成也不执行测试代码"；
- `packaging/claude-code/commands/design.md:2` 与 `orchestration/dag/first-design.yaml:3` 把 A1–A9 叫"首次验收测试设计"；
- `console/web/src/features/guide/GuidePage.tsx:64,67,166` 向用户宣称"只做设计与保障，不生成、也不执行测试代码"。

但产品实际能力已经覆盖需求分析 → 策略/建模 → 覆盖义务 → 测试点 → 用例 → 自动化设计/规划/代码 → 本地执行 → 失败归因 → 独立评审 → 控制台工作区。继续用"验收测试设计"做产品名和边界有三个问题：

1. **名不副实**：控制台与自动化保障已经在生成、执行测试代码，旧文案是事实错误。
2. **边界错位**：用户会以为这是"写验收测试文档"的工具，而不是端到端 QA agent harness。
3. **概念混淆**："验收测试"是测试层级/用例类型，却被当成整个产品身份。

本设计把"验收测试"降级为测试资产的一档，把产品身份提升为 QA 测试 agent harness。**只调整身份、术语、文案与报告命名；不新增能力，不改门禁语义。**

## 2. 已确认的决策

与需求方确认：

1. **定位**：ATD 是端到端的 QA 测试 agent harness，产出可执行、可评审、可追溯的测试资产。
2. **验收测试降级**：只作为 `test_type` 的一种取值/测试层级，不再作为产品名、流水线名或报告名。
3. **本期只做 P1 + P2**：P1 身份与文案、P2 最终报告改名；P3 插件命名空间改名另起一次破坏性变更。
4. **历史设计文档不改正文**：在旧 spec 顶部加"已被本设计取代"的注记，保留历史原貌。
5. **保留领域术语**：`acceptance_criteria`（需求字段）、`test_type = acceptance`、"验收标准""契约验收"继续使用。
6. **流水线显示名改为"全新测试设计"**：所有面向用户/代理的"首次设计""首次验收测试设计""首次测试设计"统一改为"全新测试设计"；内部 ID `first-design`、DAG id、run intent 不变。

## 3. 目标、非目标与反目标

### 目标

- 所有面向用户/代理的文案与描述统一采用"QA 测试 agent harness / 测试资产"定位。
- "验收测试"只出现在测试层级/用例类型的语境里。
- 人类可读的首次流水线统一叫"全新测试设计"，与"变更""自动化"并列；内部 ID 仍为 `first-design`。
- 最终报告从 `final/acceptance-test-design.md` 改名为 `final/test-design-report.md`。
- 删除控制台中"不生成、也不执行测试代码"等已失真的断言，换成准确边界。
- 为后续 P3（命名空间 `atd-test-design` → `atd`）留下清晰迁移说明。

### 非目标

- 不新增或删减流水线节点、门禁编号（G1–G5、E-G1–E-G5、C-G*）。
- 不修改 schema 字段名、artifact envelope、run.json 结构。
- 不改历史 spec 正文（只加注记）。
- 不重命名插件 id 或命令命名空间（P3 另起）。
- 不实现浏览器/App/桌面/MCP 自动化。

### 反目标（做了就算失败）

- 把 `acceptance_criteria` 或 `test_type = acceptance` 一起改掉，破坏需求与用例语义。
- 只改 README，不改控制台里自相矛盾的文案。
- 借定位调整顺手改门禁行为或流水线输出。
- 宣称已支持 `browser` / `mcp` / `desktop` 自动化（当前仅 `common` + 本地 pytest）。
- 把历史设计文档的正文改写成"看起来一直如此"。

## 4. 目标定位与概念模型

### 一句话定位

> ATD 是一个端到端的 QA 测试 agent harness：从需求与变更出发，产出可执行、可评审、可追溯的测试资产，并用质量门禁留下证据。

### 测试资产层级

| 层级 | 资产 | 形态 |
|---|---|---|
| 需求与策略 | `requirement-ir`、`strategy-ir`、`test-model-ir` | 可评审 |
| 覆盖与测试点 | 覆盖义务台账、`test-point-ir` | 可评审 |
| 用例 | `test-case-ir` / Case YAML，`test_type` 标识层级 | 可评审、可执行 |
| 自动化 | `automation-design-ir`、`automation-plan-ir`、pytest 代码、keyword | 可执行 |
| 证据 | G1–G5、E-G1–E-G5、评审报告、基线 | 机器可查 |

"验收测试"是三层用例中的一种测试层级，通过 `test_type = acceptance` 表达，不是容器、不是产品名。

### 职责边界

- **做**：需求/变更 → 策略/建模 → 覆盖义务 → 测试点 → 用例 → 自动化代码 → 评审与门禁证据；本地执行仅作为资产验证（E-G3）。
- **不做**：CI/CD 编排与调度、缺陷工单生命周期、生产监控/线上巡检、替代人工评审（HITL 保留）。
- **当前不实现**：`browser` / `mcp` / `desktop` 场景自动化（见 `skills/automation-scene-playbook/SKILL.md`）。

## 5. 术语规范

| 旧表述 | 新表述 | 说明 |
|---|---|---|
| 验收测试设计插件 | QA 测试 agent harness | 产品身份 |
| 测试设计与变更保障插件 | QA 测试 agent harness（含变更保障） | 产品身份 |
| 验收测试设计文档 | 测试设计报告 | 最终产物 |
| 首次验收测试设计流水线/DAG | 全新测试设计流水线/DAG | 流水线名 |
| 首次设计 / 首次测试设计 | 全新测试设计 | 流水线的人类可读名；内部 ID 不变 |
| 验收测试用例 | 测试用例 | 用例；层级由 `test_type` 表达 |
| `acceptance-test-design.md` | `test-design-report.md` | 最终报告文件名 |
| 只做设计与保障，不生成也不执行测试代码 | 见第 4 节职责边界 | 失真的旧非目标 |

**保留不变**（不要全局替换）：

- `acceptance_criteria` 字段，以及"验收标准"（需求语境）。
- `test_type` 的 `acceptance` 取值，以及"验收测试"作为测试层级。
- "契约验收"（`mock-pytest` / assurance scope 语境）。
- 门禁编号、流水线 ID（`first-design`、`change`、`automation` 等）与 run intent。
- 序号/副词用法的"首次"（如 `automate.md` 的"首次或全量运行"）不改。
- ISO/IEC/IEEE 29119-3 与 ISTQB 口径。

## 6. 改动清单

### 6.1 P1：身份与文案（无破坏）

| 文件 | 位置 | 改动 |
|---|---|---|
| `README.md` | 标题、1-5 行，以及 11、34、112、222、247、309、440、453 行的"首次设计" | 标题改为端到端 QA 测试 agent harness；首段改为"产出可执行、可评审、可追溯的测试资产"；补一句"验收测试是其中一种测试层级"；"首次设计"→"全新测试设计" |
| `.claude-plugin/marketplace.json` | `plugins[0].description`、`metadata.description` | 改为新定位；把过时的 `（M4）` 明确改为 `（M6）`；`metadata.description` 去掉过窄的"测试设计"字样（保持"本地插件市场"语义即可） |
| `build.mjs` | 201 行 | 与 marketplace 使用同一句新描述；它才是生成 `dist/claude-code/.claude-plugin/plugin.json` 的来源，不改则重新构建后安装清单仍显示旧文案 |
| `packaging/claude-code/commands/design.md` | 2、6、8 行 | description、H1、正文："首次验收测试设计流水线""首次设计流水线"→"全新测试设计流水线" |
| `packaging/claude-code/commands/run.md` | 2、62、95、124 行 | "首次设计"→"全新测试设计" |
| `packaging/claude-code/commands/change.md` | 104 行 | "首次设计"→"全新测试设计" |
| `packaging/claude-code/commands/status.md` | 79 行 | "首次设计"→"全新测试设计" |
| `packaging/dsh/lib/workflow.js` | 60-62、77 行 | "首次验收测试设计流水线""首次设计"→"全新测试设计" |
| `packaging/dsh/lib/tools.js` | 401 行 | "渲染验收测试设计文档" → "渲染测试设计报告" |
| `packaging/dsh/lib/automation-workflow.js` | 134 行 | "首次测试设计"→"全新测试设计" |
| `packaging/dsh/workflow-tool.js` | 112、141、325 行 | "首次设计"→"全新测试设计" |
| `packaging/dsh/workflows/design-seg1..5.workflow.js` | 各文件第 1 行注释 | "首次设计流水线"→"全新测试设计流水线" |
| `packaging/dsh/README.md` | 110-114 行表格 | "首次设计"→"全新测试设计" |
| `orchestration/dag/first-design.yaml` | 3 行 | "首次验收测试设计 DAG" → "全新测试设计 DAG" |
| `runtime/contracts/model-output-contract.md` | 56-58 行 | "首次设计"→"全新测试设计" |
| `console/web/src/features/guide/GuidePage.tsx` | 64, 67, 166 行 | 标题改"到可执行、可评审的测试资产"；删除"不生成、也不执行测试代码"，换成第 4 节边界 |
| `console/web/src/features/guide/guideData.ts` | 12、61 行 | 流水线标题 `'首次设计'`→`'全新测试设计'`；"渲染验收测试设计文档"→"渲染测试设计报告" |
| `console/web/src/features/guide/guide.test.tsx` | 55、91、97 行 | 夹具描述、流水线标题断言、DAG 描述断言同步 |
| `console/web/src/features/artifacts/assurance.test.tsx` | 50 行 | 夹具理由"先做首次设计"→"先做全新测试设计" |
| `runtime/prompts/document-assembler.md` | 5 行 | "生成测试设计报告中的叙述性章节" |
| `runtime/prompts/module-case-designer.md` | 5 行 | "转换为可执行、可判定的测试用例" |
| `runtime/prompts/automation-designer.md` | 5 行 | "已批准的测试用例" |
| `skills/test-case-standard/SKILL.md` | 3 行 | "可执行可判定的测试用例" |
| `skills/automation-design/SKILL.md` | 11 行 | "把测试用例转成自动化"；"首次设计"→"全新测试设计" |
| `skills/atd-pipeline/SKILL.md` | 3、93、98 行 | "首次设计"→"全新测试设计" |
| `tools/atd/render.ts` | 1, 147 行 | 注释与文档一级标题改为"测试设计报告" |
| `tools/atd/tests/test_full_pipeline.test.ts` | 363 行 | 标题断言同步 |
| `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md` | 文首 | 加"已被 `2026-12-07-atd-qa-harness-positioning-design.md` 取代"注记，正文不动 |
| `docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md` | 文首 | 同上注记 |

**不改的"首次"**：`packaging/claude-code/commands/automate.md:200` 的"首次或全量运行"是序号/副词用法，不是流水线名，保持原样。历史 spec 与 plan 中的"首次设计"作为历史记录保留。

**注记范围**：只给这两篇产品身份文档加"已被取代"注记。其他历史文档不在此列——

- 控制台设计文档里的"控制台不执行 workflow/不生成产物"仍是事实（执行由工具平面完成，控制台只展示），不改。
- 覆盖口径、决策闭环、HITL 等 spec 与 M0–M6 的历史 plan 是各自范围的设计记录，不因产品定位变化而失实，保持原样。

这样既避免留下看起来仍然生效的旧定位，又不改写历史。

### 6.2 P2：最终报告改名（低破坏）

`final/acceptance-test-design.md` → `final/test-design-report.md`，同步以下位置：

| 文件 | 位置 |
|---|---|
| `tools/atd/cli.ts` | 1455 行（`render-doc` 输出路径） |
| `tools/atd/tool_contract.json` | 32 行（`atd.render_doc.outputs`） |
| `orchestration/dag/first-design.yaml` | 102 行（A9 outputs） |
| `orchestration/dag/change.yaml` | 71 行（C6B outputs） |
| `runtime/profiles/document-assembler.agent.yaml` | 38 行（`output.schema`） |
| `runtime/prompts/document-assembler.md` | 34 行改为 `final/test-design-report.md`；11 行引用的 `templates/acceptance-test-design.md.tmpl` 在仓库中不存在，删除该悬空引用（我的判断） |
| `tools/atd/tests/test_e2e_golden.test.ts` | 230 行（文件存在断言） |
| `tools/atd/render.ts` | 147 行（一级标题，与 P1 同处） |

**兼容性**：

- 旧运行目录中的 `run.json` 记录的是各自产物路径，控制台按清单读取，不硬编码文件名；旧运行继续可读。
- 仓库内硬编码文件名的地方只有上表与一个测试（已用 grep 确认）。
- 不双写旧名，避免两个"真相"；如果外部消费方依赖旧文件名，在发布说明里给出迁移提示。

### 6.3 P3：插件命名空间（本期不做）

`atd-test-design` → `atd`，命令从 `/atd-test-design:run` 变为 `/atd:run`。涉及 marketplace、安装缓存、全部命令文档与用户习惯。需要独立 major、迁移说明和一次真实安装验证；本设计只留记录。

### 6.4 版本对齐（我的判断）

P2 改变了用户可见的产物名，marketplace 依赖版本号发现更新，因此本次把版本从 `0.8.0` 升到 `0.9.0`：

- `versions.lock` 的 `adapter_claude_code`；
- `.claude-plugin/marketplace.json` 的 `plugins[0].version`。

`build.mjs` 从 `versions.lock` 读取版本生成 `dist/claude-code/.claude-plugin/plugin.json`，两处必须一致。如果发布节奏要求并入其他版本号，实施者只需保持这两个来源一致，其余步骤不变。

## 7. 兼容性与发布

- `dist/`、`tools/atd/dist/cli.js` 是构建产物：只改源文件，然后重新构建；不要手工编辑 dist。
- `packaging/dsh/lib/*.js` 与 `packaging/claude-code/*` 是受版本控制的打包源模板，可直接改。
- 控制台 UI 改动后，需要按仓库既有流程把前端构建同步到插件缓存与 marketplace dist，控制台才会看到新文案（见项目记忆 `console-plugin-build-sync`）。
- 当前工作树存在与本设计无关的未提交改动（`console/src/*`、`console/web/src/features/run/*` 等）；实施时只触碰本清单内文件，避免混入或覆盖。

## 8. 验证

实施完成后至少运行：

1. `npm run typecheck`
2. `npm run test:atd`
3. 控制台测试：`cd console && npm test` 与 `cd console/web && npm test`（以实际脚本为准）
4. `npm run build`，确认 `dist/claude-code` 与 `dist/dsh` 生成成功
5. 定向 grep：用户可见源码（含 `runtime/prompts`、`runtime/contracts`、`build.mjs`、`packaging/`、`console/`）中不再出现"验收测试设计""验收测试用例"作为产品/产物名；流水线语境不再出现"首次设计"（`automate.md` 的"首次或全量运行"与历史 spec/plan 除外）；确认 `acceptance_criteria`、`test_type = acceptance`、"验收标准"未被误改
6. 跑一次 `render-doc`（或黄金端到端测试），确认输出为 `final/test-design-report.md` 且标题为"测试设计报告"
7. 构建后检查 `dist/claude-code/.claude-plugin/plugin.json`：描述为新定位、版本为 `0.9.0`（若采用 6.4 建议）

## 9. 留给实施者的决定

- 控制台 hero 副文案与第 166 行说明的最终措辞（需准确、简短、不再声称"不执行代码"）。
- README 是否需要单独加一节"术语"；建议加，但篇幅由实施者控制。
- 是否在 `test_type` 的文档中补一份推荐取值（如 `acceptance`、`system`、`integration`），还是仅说明其为自由字符串。
- P2 是否需要发布说明模板；建议在 PR 描述里写一段迁移提示即可。
