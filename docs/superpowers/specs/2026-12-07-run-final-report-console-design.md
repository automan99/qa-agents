# ATD 运行最终报告：控制台展示与自动化报告设计

日期：2026-12-07
状态：设计已确认，待实施计划
范围：把设计/变更 run 已有的 `final/test-design-report.md` 变成控制台可读的交付物，并为自动化/自动化变更 step 新增确定性的 `final/automation-report.md`。不改变流水线语义与门禁编号。

## 1. 背景与意图

A9 的《测试设计报告》已经由工具平面渲染到 `<run_dir>/final/test-design-report.md`，但它实际上不可见：

- 控制台产物接口只遍历 `<run_dir>/artifacts/**`，且只收 `.json`（`console/src/artifacts.ts:84`、`:115-118`）；`final/` 不会进入产物清单。
- 运行详情只有概览 / 评审 / 产物 / 门禁 / 豁免 / 日志六个标签（`console/web/src/features/run/RunDetailPage.tsx:35`），没有报告入口。
- 唯一可用的 Markdown 渲染器 `MarkdownPreview` 只支持标题、列表和代码块，不支持表格（`console/web/src/features/product/MarkdownPreview.tsx:71-88`）；而设计报告主体就是表格。

自动化侧同样没有持久化报告。`packaging/claude-code/commands/automate.md` 的“最终报告”只是要求代理在对话里汇总，没有写入 `final/` 的文件；自动化 run 的终态产物散在 execution/review/coverage/publish 多个 JSON 里。用户只能逐个产物点开看。

需求方确认：

1. 设计/变更与自动化/自动化变更四类 step 都应该有最终报告。
2. 控制台应该展示报告，而不是只留一个磁盘路径。
3. 自动化报告先做纯工具平面确定性渲染，不新增 A9 式叙述代理；设计报告保留现有叙述。

## 2. 运行模型与报告归属

自动化不是独立的 run 类型，而是同一个 run 上的后续 step。当前实现中：

- `init-run` 只接受 `--dag first-design|change`，`run.json.dag` 永远是第一个 step 的 DAG；
- `run.json.workflow_plan.steps` 才是计划真相，但旧 run 可能没有它；
- `run.json.capability_profile.automation.scope = full | incremental` 表示是否追加自动化 step；
- 一个 run 完全可能同时有设计/变更产物和自动化产物，golden run `evaluation/golden-dataset/automation/reference/AUTO-001` 就是 `dag: first-design` + `capability_profile.automation.scope: full`。

因此：

- 报告类型不能只看 `run.json.dag`。
- 一个 run 可以同时拥有两份报告：设计报告与自动化报告。
- 控制台“报告”入口是一个，内部按可用报告切换。

报告预期类型按以下顺序推断：

1. 若 `run.json.workflow_plan.steps` 存在：
   - 含 `first-design` 或 `change` → 设计报告；
   - 含 `automation` 或 `automation-change` → 自动化报告。
2. 否则回退到旧字段：
   - `run.json.dag` 为 `first-design` / `change` → 设计报告；
   - `capability_profile.automation.enabled === true` 且 `scope !== off`，或存在任一自动化产物（`automation-design-ir.json`、`automation-plan-ir.json`、`execution-report-ir.json`、`automation-review-report.json`、`publish-record.json`、`automation-change-set.json`）→ 自动化报告。
   - `run.json.dag` 为 `automation` / `automation-change`（未来运行模型）→ 自动化报告。
3. 仍无信号时按设计报告处理，保持旧行为。

自动化报告的门禁：

- `workflow_plan` 含 `automation-change`，或回退信号为 `scope: incremental` / 存在 `automation-change-set.json` → `E-C-G5`。
- 否则 → `E-G5`。

设计报告的门禁：

- `workflow_plan` 含 `change`，或回退 `dag: change` → `C-G4`。
- 否则 → `G5`。

## 3. 目标、非目标与反目标

### 目标

- 可报告的 run 在控制台有统一“报告”入口，支持阅读、查看源文件、下载。
- 一个 run 的两份报告都能访问，不互相覆盖。
- 报告附近显示对应的最终门禁状态与生成时间；门禁未通过时明确“不可作为交付”。
- 自动化报告覆盖全量与增量两条自动化链路，内容来自既有产物，不新增代理判断。
- 运行列表与工作台的完成态提供报告入口。
- Markdown 渲染支持 GFM 表格，报告不因表格而破版。

### 非目标

- 不在控制台编辑报告。
- 不为自动化新增叙述代理或新的门禁。
- 不自动为门禁通过前的 run 生成“半成品报告”；显式执行 `render-doc` 不在禁止范围内。
- 不提供匿名公开分享或 PDF 专用导出；沿用现有控制台认证，下载 Markdown 源文件即可。
- 不改设计报告的现有章节与文案。
- 不改 G1–G5 / C-G4 / E-G1–E-G5 / E-C-G1–E-C-G5 的语义。
- 不改 artifact envelope 或既有 schema 字段。
- 不修改 `StageRibbon` 或当前进行中的运行流重构。

### 反目标（做了就算失败）

- 控制台自己拼装或重算报告内容，导致展示与工具平面产物不一致。
- 为自动化报告编造通过数、覆盖率或缺省为 0 的证据。
- 通过通用文件下载接口暴露 run 目录里的任意文件。
- 最终门禁失败却让控制台把报告显示成“可交付”。
- 用缺失的自动化产物渲染出一份看起来完整的报告。
- 只改 YAML DAG 或只改文档，实际命令链仍然不生成自动化报告。

## 4. 报告契约

| 报告类型 | 文件 | 标题 | 最终门禁 |
|---|---|---|---|
| 设计 / 变更 | `final/test-design-report.md` | 测试设计报告 | G5 / C-G4 |
| 自动化 / 自动化变更 | `final/automation-report.md` | 自动化测试报告 | E-G5 / E-C-G5 |

规则：

- 两份报告可以同时存在；控制台按可用性列出，不按 `run.json.dag` 二选一。
- 报告是只读生成物，唯一写入者是工具平面 CLI。
- 不新增 sidecar 元数据文件；预期类型按 §2 推断，文件是否存在决定 `available`。
- 文件不存在时 API 返回成功但 `available: false`，不把“尚未生成”当 500/404。
- 历史 run 不自动回填；需要时显式重跑 `render-doc`。自动化历史 run 若产物齐全，也可以手动补渲染。

## 5. 自动化报告渲染

### 5.1 模块与命令

新增 `tools/atd/render_automation.ts`，导出：

```ts
export function render_automation_document(
  artifacts: Obj,
  narrative?: Obj | null,
  options?: { baselineDir?: string | null },
): string;
```

`render-doc` 增加显式参数，不做按 `run.json.dag` 的自动二选一：

```bash
render-doc --run-dir <run_dir> [--kind design|automation] [--baseline-dir <baseline_dir>]
```

- `--kind` 默认 `design`，保持现有行为。
- `--kind automation` 输出 `final/automation-report.md`。
- 设计/变更命令继续调用不带 `--kind` 的 `render-doc`；自动化命令显式传 `--kind automation`。
- `--baseline-dir` 可选；只在该参数显式给出时读取外部 `automation-baseline-manifest.json`，否则只使用 run 内产物。
- 共享的表格转义、行提取、整数与比例格式化从 `render.ts` 抽到小型公共模块（或导出复用），避免两份实现漂移。

### 5.2 章节与数据来源

| 章节 | 内容 | 来源 |
|---|---|---|
| 1. 概要 | run、project、code root、target root、计划项数、自动化处置计数 | `automation-plan-ir.json`、`run.json` |
| 2. 输入与基线 | 来源引用、接口 IR、基线 id、environment profile | `interface-ir-*.json`、`automation-baseline-manifest.json`（可选）、`environment-profile-ir.json` |
| 3. 设计与计划 | 绑定数、能力数、未解析项、计划项表（用例、处置、代码目标、场景） | `automation-design-ir.json`、`automation-plan-ir.json` / `automation-plan-incremental-ir.json` |
| 4. 代码资产 | 用例 → 文件映射、哈希、stub/implemented 计数、关键字实现 | `code-manifest.json`、`keyword-ir.json` |
| 5. 执行结果 | 每个执行 run 的 adapter、时间、通过/失败/跳过/错误计数；失败与错误明细 | `execution-report-ir.json` |
| 6. 失败归因与 flake | 按 failure_category 计数、重试、隔离、flaky/high-risk flaky | `execution-report-ir.json`、`flake-report-ir.json` |
| 7. 自动化覆盖 | total / designed / automated / verified、按风险等级 | `automation-coverage-ir.json` |
| 8. 评审结论 | verdict、findings 数量与明细、reviewer role、target artifacts | `automation-review-report.json` |
| 9. 封存与发布 | 发布状态、dry-run、target root、文件计数、baseline id；可选基线 manifest 摘要 | `publish-record.json`（兼容旧 `publish-record-ir.json`）、外部 baseline manifest（仅 `--baseline-dir`） |
| 10. 变更范围 | 仅自动化变更：新增/修改/移除/未变计数与回归范围 | `automation-change-set.json` |
| 11. 待定项 | 未解析能力、manual/pending 处置、预检 blocking/warnings、未归因失败、未发布 | 上述产物汇总 |
| 12. 装配说明 | 可选；存在 `artifacts/automation-assembly-narrative.json` 时渲染 | narrative（v1 无生产者） |

发布与基线字段以当前实现为准：

- `publish-record.json` 的 `artifact_type` 为 `publish_record`，有 `status: published | publish_failed`、`dry_run`、`baseline_id`、`target_root`、`files`、`error`；没有 `applied`。报告中“已发布”由 `status === published && dry_run === false` 推导。
- `automation-baseline-manifest.json` 写在 `--baseline-dir` 指向的外部基线目录，不在 run artifacts 里。未提供 `--baseline-dir` 时，报告只写 `publish-record.json` 中的 `baseline_id`，并明确“基线 manifest 位于外部目录，未随 run 提供”。
- 旧 `publish-record-ir.json` 与 `automation-baseline-ir.json` 只做读取兼容，不新写。

### 5.3 确定性规则

- 只读取 `<run_dir>/artifacts/` 下的已知产物；`--baseline-dir` 是显式例外。不访问网络，不读当前时间，不使用随机数。控制台显示文件 mtime 作为生成时间。
- 所有表格按稳定键排序；同一输入产生逐字节一致输出。
- 缺失产物显示“未生成”或“缺失”，不得显示为 0，也不得推导“通过”。
- 失败/错误明细必须带 `case_id`、`status`、`failure_category`、`message`；没有证据的结论不写。
- 表格单元格继续做 HTML 与竖线转义；不允许原始 HTML 进入报告。
- 执行结果至少覆盖最新一次 run；多次执行时先给汇总表，再给失败/错误明细，完整结果仍以 `execution-report-ir.json` 为准。
- 自动化变更 run 如果存在增量计划，计划章节优先使用增量计划，并在变更范围章节说明哪些用例未受影响。

### 5.4 生成时机

- 设计 / 变更：维持现状（A9 的 `render-doc`；变更的 C6B）。
- 自动化全量：在发布 apply、基线封存、E-G5 通过之后生成。
- 自动化变更：在 E-C-G5 通过、基线封存之后生成。
- `complete-run` 的判定不变；报告不是门禁条件。

## 6. 实际生成链路

只改 YAML DAG 不会让报告自动出现；当前可执行链路是手写 workflow 与显式 CLI，必须一起改。

- `orchestration/dag/automation.yaml`：增加 `E13 report-render`（`tool-plane`，依赖 `E11.5` 与 `E12`，输出 `automation-report.md`，不新增门禁），仅作为目标编排形态。
- `orchestration/dag/automation-change.yaml`：增加 `E-C7 report-render`（依赖 `E-C5.5` 与 `E-C6`，输出 `automation-report.md`，不新增门禁）。
- `packaging/claude-code/commands/automate.md` 第 10 节：E-G5 通过后增加第 5 步
  `render-doc --kind automation --baseline-dir "<baseline>"`，再 `complete-run`；把“最终报告”改为报告路径 + 控制台入口，不再要求只写对话总结。
- `packaging/claude-code/commands/automation-review.md` 第 5 节：同样在 E-G5 后渲染。
- `packaging/claude-code/commands/automation-run.md`：在发布/E-G5 说明处指向上述渲染步骤。
- `packaging/dsh/workflows/automation-change.workflow.js`：在 `seal` 之后调用 `atd_render_doc`，参数带 `kind: "automation"` 与基线目录。
- `packaging/dsh/lib/tools.js` 与 `tools/atd/tool_contract.json`：`atd_render_doc` 增加可选 `kind` 与 `baseline_dir`，保持旧调用兼容。
- `packaging/dsh/workflows/automation.workflow.js` 当前止于 E11/E-G4，E-G5 与发布不在工作流内；在 notes 中明确“E-G5 通过后由命令文档调用 render-doc”，不伪造自动渲染。

## 7. 控制台 API

### 7.1 报告列表

新增 `console/src/reports.ts`，导出报告类型推断与读取：

```ts
export type ReportKind = 'design' | 'automation';

export interface RunReportSummary {
  kind: ReportKind;
  title: string;
  filename: string;
  available: boolean;
  generatedAt: string | null;
  gateId: string;
}

export async function listRunReports(runDir: string): Promise<RunReportSummary[]>;
export async function readRunReport(
  runDir: string,
  kind: ReportKind,
): Promise<RunReportSummary & { markdown: string | null }>;
```

`listRunReports` 读取 `run.json`，按 §2 推断预期报告，逐项 `stat` 固定文件名：

- `GET /api/runs/:projectId/:runId/reports` → `{ items: RunReportSummary[] }`
- `GET /api/runs/:projectId/:runId/reports/:kind` → summary + `markdown`

规则：

- `kind` 只接受 `design | automation`；非法值 400，非预期类型 404。
- 复用 `runDirFor` 校验 project/run 与 `run.json` 存在；run 不存在 404。
- 文件路径只由固定映射决定，不接受任何路径参数。
- 文件不存在 → 200 `available: false`；文件存在但超过 2 MiB → 413 `report_too_large`；读取失败 → 500，不得静默返回空报告。

### 7.2 列表与工作台入口

- `RunListItem` 与 `CompletedRun` 增加 `hasReport: boolean`。
- `listRuns` 对每个 run 调一次轻量的 `listRunReports`（或只做两个固定路径 `stat`）；工作台只对已完成 run 做同样判断。
- 前端据此显示“报告”入口；没有报告的 run 不显示死链。
- 运行详情标签始终显示“报告”；是否可读由报告视图自己判断。

## 8. 控制台 UI

### 8.1 运行详情

- `TAB_IDS` 改为 `['overview', 'report', 'review', 'artifacts', 'gates', 'waivers', 'logs']`，新增路由 `report`。
- 新增 `RunReportView`：
  - 先请求报告列表；加载中 Spinner，接口错误 ErrorState。
  - 只有一份可用报告时直接展示；两份时显示分段选择器“测试设计报告 / 自动化测试报告”，默认选择第一份可用报告。
  - 每份报告独立请求正文，避免一次拉取两份大文件。
  - 顶部显示：标题、生成时间、文件名、该报告对应的最终门禁徽标。
  - 对应最终门禁不是 pass（含缺失）→ 警示横幅“最终门禁未通过，报告不可作为交付”。
  - 工具栏：阅读 / 源文件 / 下载。
  - 阅读：用支持表格的 `MarkdownPreview` 渲染。
  - 源文件：等宽 `<pre>` 展示原始 Markdown，可滚动。
  - 下载：前端用已获取的 Markdown 生成 Blob，文件名为契约中的文件名。
- 不改 `StageRibbon`；不要求在阶段条上增加报告节点。

### 8.2 运行列表与工作台

- 运行列表在运行 ID 下方或行内增加“报告”链接，仅在 `hasReport` 为 true 时显示，指向 `/runs/:projectId/:runId/report`。
- 工作台“最近完成”卡片增加次级“报告”入口；避免嵌套 `<Link>`，改为行容器内两个链接。
- 报告入口不改变现有行/卡片的主跳转目标（仍进入运行概览）。

### 8.3 Markdown 渲染

- 扩展现有 `MarkdownPreview`，增加 GFM 表格：
  - 连续的 `| ... |` 行成表；第二行是 `---|---` 分隔行时作为表头分隔。
  - 表格外层提供横向滚动；单元格按纯文本渲染。
  - 支持报告里已有的 `<br>` 换行（转为 React 换行），并把 `&lt;`、`&gt;`、`&amp;` 等基本实体按文本还原。
- 不引入新的 Markdown 依赖；如果实现中发现内联格式（粗体、行内代码）成为必要条件，再单独评估。
- 现有需求页的 Markdown 渲染行为保持兼容，新增表格能力不会改变非表格文本。

## 9. 测试与验收

### 工具平面

- `render_automation_document` 单元测试：使用当前契约的自动化夹具，断言章节、执行计数、覆盖、评审、发布内容。
- 兼容测试：旧 `publish-record-ir.json` / `automation-baseline-ir.json` 夹具仍可渲染。
- 缺失产物测试：删除 execution/coverage/review 后，报告写“缺失”，不得出现伪造的通过数与 0 覆盖。
- 转义测试：恶意标题/消息不产生原始 HTML。
- `render-doc` 参数测试：默认 design；`--kind automation` 输出 `automation-report.md`；`--baseline-dir` 读取 manifest；旧调用不变。
- 确定性测试：同一输入连续渲染结果完全一致。
- 预期报告类型推断测试：合并 run（设计 + 自动化）、旧 run（无 `workflow_plan`）、增量 run、纯自动化 run。

### 控制台服务端

- 列表接口返回预期报告及 `available`；正文接口返回 Markdown 与 mtime。
- 报告缺失时 200 `available: false`；run 不存在 404；非法 kind 400；非预期 kind 404；超限文件 413。
- 路径参数无法影响实际读取文件。
- `listRuns` / workbench 的 `hasReport` 与实际文件一致。

### 控制台前端

- `RunReportView`：单报告、双报告切换、缺失空态、门禁通过、门禁失败横幅、阅读 / 源文件 / 下载。
- `MarkdownPreview`：表头、分隔行、单元格、`<br>`、实体还原。
- 运行详情：`/report` 路由可达；其余标签行为不变。
- 运行列表与工作台：有报告才显示入口。

### 手动验收

- 对设计 run 执行 `render-doc`，控制台报告标签可见并可下载。
- 对自动化 run 执行 `render-doc --kind automation --baseline-dir ...`，同一标签出现第二份报告并可切换。
- 门禁未通过但报告已显式渲染时，横幅出现。
- 无报告的旧 run 显示空态，不报错。

## 10. 迁移与兼容

- 设计/变更报告路径与内容不变；现有 golden 测试与 `docs/usage.md` 的布局继续成立。
- 自动化报告是新文件，不覆盖任何既有产物。
- 历史 run 不自动回填；控制台对缺失报告显示空态。
- 旧自动化产物字段（`publish-record-ir.json`、`automation-baseline-ir.json`）只读兼容，不新写。
- `final/` 仍然只放报告，不扩展到任意文件浏览。
- 插件打包时新增的 `render_automation.ts`、DAG 节点、命令文档与工具契约会随工具平面一起发布。

## 11. 风险

| 风险 | 处理 |
|---|---|
| 自动化产物不齐，渲染出误导性报告 | 缺失即写“缺失”，并列入待定项；不推导通过 |
| 报告过大拖慢控制台 | 2 MiB 上限，超限明确报错 |
| 控制台展示与磁盘报告漂移 | 控制台只读文件，不做二次拼装 |
| 门禁失败被误读为可交付 | 报告顶部固定门禁横幅 |
| 合并 run 的两份报告互相覆盖 | 固定文件名 + 报告列表 + 切换器 |
| 基线 manifest 在 run 外 | 报告显式说明；需要摘要时传 `--baseline-dir` |
| 与进行中的运行流重构冲突 | 不修改 `StageRibbon`；改动集中在报告模块、路由与报告视图 |
| UI 改动未同步到插件缓存 | 按现有构建/同步流程产出后再验收 |

## 12. 留给实施者的决定

- 报告视图的工具栏布局、双报告切换器样式与移动端断点。
- `MarkdownPreview` 表格单元格是否需要支持行内粗体/代码；先不做不影响验收。
- 是否在“报告”标签上加可用性徽标；不改变行为。
- `hasReport` 的 `stat` 是否需要短 TTL 缓存；先用直读。
- 自动化报告各表格是否按规模截断；默认完整渲染，只有超出 2 MiB 时才需要另行处理。
