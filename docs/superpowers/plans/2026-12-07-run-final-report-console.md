# ATD 运行最终报告与自动化报告 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让设计/变更与自动化/自动化变更 run 的最终报告落入 `final/`，并在控制台可读、可切换、可下载。

**Architecture:** 工具平面新增确定性自动化报告渲染器，`render-doc` 通过显式 `--kind` 选择渲染器；控制台服务端按 `run.json` 的 step/profile 推断预期报告并只读固定文件，前端在运行详情“报告”标签中展示一份或两份报告。

**Tech Stack:** Node 20 + TypeScript（ESM）、node:test、Fastify、React 19、React Router、TanStack Query、Vitest、MSW。

**Spec:** `docs/superpowers/specs/2026-12-07-run-final-report-console-design.md`

## Global Constraints

- 报告文件名固定：`final/test-design-report.md`、`final/automation-report.md`；不接受路径参数。
- `render-doc` 默认 `--kind design`；自动化显式传 `--kind automation`；可选 `--baseline-dir`。
- 控制台只读报告，不编辑、不重算；工具平面是唯一写入者。
- 报告正文超过 2 MiB 返回 413 `report_too_large`；文件缺失返回 200 `available: false`。
- 不新增 Markdown 依赖；扩展现有 `MarkdownPreview`。
- 中文用户可见文案；machine identifiers 保持英文。
- 不修改 `console/web/src/features/run/StageRibbon.tsx`。
- 不改变任何门禁语义或 artifact schema。
- 测试命令：
  - 工具平面：`node --import tsx --test --test-concurrency=1 <test-file>`
  - 控制台服务端：`node --import tsx --test console/test/<test-file>`
  - 控制台前端：`npm --prefix console/web test -- <test-file>`
- 控制台 UI 改动后，验收前按仓库既有流程构建并同步到插件缓存与 `dist/claude-code`。

## Review Focus

1. **合并 run**：一个 run 同时有设计报告和自动化报告时，两份都必须可达，不能被 `run.json.dag` 二选一藏掉。
2. **旧 run 推断**：没有 `workflow_plan`、只有 `capability_profile.automation.scope = full|incremental` 的 run，仍要推断出自动化报告与正确门禁。
3. **自动化产物缺失**：缺 execution / coverage / review / publish 时，报告必须写“未生成/缺失”，不得伪造通过数或 0 覆盖。
4. **门禁失败但报告存在**：显式渲染过报告、但最终门禁未通过时，控制台必须显示“不可作为交付”横幅。
5. **不可信表格内容**：标题或消息含 `<script>`、竖线、`<br>` 时，报告与控制台都必须转义/正确渲染，不能注入 HTML 或破表。

---

### Task 1: 抽取共享渲染辅助函数

**Files:**
- Create: `tools/atd/render_common.ts`
- Modify: `tools/atd/render.ts`
- Test: `tools/atd/tests/test_full_pipeline.test.ts`、`tools/atd/tests/test_coverage_cli.test.ts`（既有测试，不改断言）

**Interfaces:**
- Consumes: `tools/atd/coverage-core.ts` 的 `Obj`、`isDict`、`pyStr`。
- Produces:
  - `rows(artifacts: Obj, artifactType: string, field: string): Obj[]`
  - `escapeCell(value: unknown): string`
  - `intValue(value: unknown): number`
  - `ratioText(value: unknown): string`

- [ ] **Step 1: 运行既有测试确认基线为绿**

```bash
node --import tsx --test --test-concurrency=1 \
  tools/atd/tests/test_full_pipeline.test.ts \
  tools/atd/tests/test_coverage_cli.test.ts
```
Expected: 全部 PASS。

- [ ] **Step 2: 新建 `tools/atd/render_common.ts`**

把 `render.ts` 中的 `_rows`、`_escape`、`_int`、`_ratio_text` 原样迁移为上述导出函数，行为不变。`escapeCell` 保持现有的 `\\`、`&`、`<`、`>`、`|`、换行转义顺序。

- [ ] **Step 3: 修改 `tools/atd/render.ts` 使用共享函数**

删除私有重复实现，改为从 `./render_common.js` 导入，并替换所有调用点（`_rows` → `rows`、`_escape` → `escapeCell`、`_int` → `intValue`、`_ratio_text` → `ratioText`）。不改变输出文本。

- [ ] **Step 4: 重跑 Step 1 的命令**

Expected: 全部 PASS，输出与此前一致。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/render_common.ts tools/atd/render.ts
git commit -m "refactor(atd): share deterministic render helpers"
```

---

### Task 2: 自动化报告渲染器

**Files:**
- Create: `tools/atd/render_automation.ts`
- Test: `tools/atd/tests/test_render_automation.test.ts`

**Interfaces:**
- Consumes: `render_common.ts` 的 `rows`、`escapeCell`、`intValue`、`ratioText`；`coverage-core.ts` 的 `Obj`、`isDict`、`pyOr`、`pyStr`。
- Produces:
  ```ts
  export interface AutomationRenderOptions {
    baselineDir?: string | null;
  }
  export function render_automation_document(
    artifacts: Obj,
    narrative?: Obj | null,
    options?: AutomationRenderOptions,
  ): string;
  ```

- [ ] **Step 1: 写失败测试**

测试文件加载 `render_automation_document`，构造最小 `artifacts`（键为 artifact_type）：

```ts
const artifacts = {
  automation_design_ir: { bindings: [], capabilities: [], unresolved: [] },
  automation_plan_ir: {
    code_root: 'workspace/code',
    target_root: 'target',
    shards: [],
    items: [{ case_id: 'TC-1', code_artifact: 'tests/test_tc_1.py', automation_disposition: 'auto', scenes: ['common'] }],
  },
  code_manifest: { code_root: 'workspace/code', artifacts: [{ path: 'tests/test_tc_1.py', status: 'verified', source_case_ids: ['TC-1'] }] },
  execution_report_ir: { runs: [{ run_id: 'RUN-A', adapter: 'mock-pytest', started_at: '2026-01-01T00:00:00Z', finished_at: '2026-01-01T00:01:00Z', results: [
    { case_id: 'TC-1', status: 'passed', failure_category: null, message: null },
    { case_id: 'TC-2', status: 'failed', failure_category: 'sut_bug', message: 'boom' },
  ] }] },
  automation_coverage_ir: { summary: { total: 2, designed: 2, automated: 2, verified: 1 } },
  automation_review_report: { verdict: 'pass', findings: [], reviewer_role: 'independent-reviewer' },
  publish_record: { status: 'published', dry_run: false, baseline_id: 'BASE-1', target_root: 'target', files: [], error: null },
};
```

断言：

- 包含 `# 自动化测试报告`、`## 5. 执行结果`、`## 7. 自动化覆盖`、`## 9. 封存与发布`。
- 执行汇总包含 `通过 1` 与 `失败 1`。
- 包含 `sut_bug` 与 `boom`。
- 包含 `BASE-1` 与 `published`。
- 缺 `execution_report_ir` 时包含 `未生成执行报告`，且不包含伪造的 `通过 0`。
- 标题含 `<script>alert(1)</script>` 时输出 `&lt;script&gt;`，不出现原始 `<script>`。
- narrative 传入 `{ execution_summary: '执行摘要' }` 时出现 `## 12. 装配说明` 与 `执行摘要`。

- [ ] **Step 2: 运行测试确认失败**

```bash
node --import tsx --test --test-concurrency=1 tools/atd/tests/test_render_automation.test.ts
```
Expected: FAIL（模块或导出不存在）。

- [ ] **Step 3: 实现渲染器**

按 Spec §5.2 输出固定章节：

```
# 自动化测试报告
> 本文档由 ATD 工具平面生成，只包含确定性章节。

## 1. 概要
## 2. 输入与基线
## 3. 设计与计划
## 4. 代码资产
## 5. 执行结果
## 6. 失败归因与 flake
## 7. 自动化覆盖
## 8. 评审结论
## 9. 封存与发布
## 10. 变更范围
## 11. 待定项
## 12. 装配说明   // 仅 narrative 非空
```

规则：

- 第 10 节始终渲染；无 `automation_change_set` 时写“本次不是自动化变更运行。”
- 执行计数从 `runs[].results[].status` 汇总；缺 `execution_report_ir` 时整节写“未生成执行报告。”
- 发布优先级：`publish_record` → 旧 `publish_record_ir`；都没有写“未生成发布记录。”。“已发布”仅当 `status === 'published' && dry_run === false`。
- `options.baselineDir` 存在时读取 `<baselineDir>/automation-baseline-manifest.json`；读取失败不抛错，写“基线 manifest 读取失败”。未提供时写 `publish_record.baseline_id` + “基线 manifest 位于外部目录，未随 run 提供”。
- 所有表格单元格用 `escapeCell`；排序稳定（按 id/path/case_id）。
- 不读取当前时间、不访问网络。

- [ ] **Step 4: 运行测试确认通过**

```bash
node --import tsx --test --test-concurrency=1 tools/atd/tests/test_render_automation.test.ts
```
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/render_automation.ts tools/atd/tests/test_render_automation.test.ts
git commit -m "feat(atd): render deterministic automation report"
```

---

### Task 3: `render-doc --kind` 与工具契约

**Files:**
- Modify: `tools/atd/cli.ts`（`_cmd_render_doc` 与命令选项）
- Modify: `tools/atd/tool_contract.json`
- Modify: `packaging/dsh/lib/tools.js`
- Test: `tools/atd/tests/test_cli_render_automation.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `render_automation_document`。
- Produces:
  - CLI：`render-doc --run-dir <dir> [--kind design|automation] [--baseline-dir <dir>]`
  - 工具：`atd_render_doc` 接受可选 `kind`、`baseline_dir`。

- [ ] **Step 1: 写失败测试**

`test_cli_render_automation.test.ts` 使用 `runCli`：

- 复制 `evaluation/golden-dataset/automation/reference/AUTO-001/artifacts` 到临时 run 的 `artifacts/`，写最小 `run.json`（`dag: 'first-design'`、`capability_profile.automation.scope: 'full'`）。
- `runCli(['render-doc','--run-dir',runDir,'--kind','automation'])`：退出码 0，`final/automation-report.md` 存在且包含 `# 自动化测试报告`。
- 不传 `--kind`：退出码 0，生成 `final/test-design-report.md`。
- 临时 baseline 目录写入 `automation-baseline-manifest.json`（含 `baseline_id: 'BASE-X'`），传 `--baseline-dir` 后报告包含 `BASE-X`。
- `--kind invalid`：非零退出码。
- 读取 `tools/atd/tool_contract.json`，断言 `atd.render_doc` 的 `inputs` 含 `kind?` 与 `baseline_dir?`。
- 读取 `packaging/dsh/lib/tools.js`，断言 `atd_render_doc` 的 `buildArgs` 使用 `args.kind` 与 `args.baseline_dir`。

- [ ] **Step 2: 运行测试确认失败**

```bash
node --import tsx --test --test-concurrency=1 tools/atd/tests/test_cli_render_automation.test.ts
```
Expected: FAIL（未知 `--kind`）。

- [ ] **Step 3: 实现 CLI 与工具契约**

`tools/atd/cli.ts`：

- `render-doc` 增加 `opt('kind', { choices: ['design','automation'], default: 'design' })` 与 `opt('baseline-dir')`。
- `_cmd_render_doc`：
  - `kind === 'automation'` → 读取可选 `artifacts/automation-assembly-narrative.json`，调用 `render_automation_document(artifacts, narrative, { baselineDir })`，写 `final/automation-report.md`。
  - 否则保持现有设计报告路径。
  - 两者都打印输出路径并返回 0。

`tools/atd/tool_contract.json` 的 `atd.render_doc`：

```json
{
  "name": "atd.render_doc",
  "argv": ["node", "tools/atd/cli.js", "render-doc"],
  "inputs": ["run_dir", "kind?", "baseline_dir?"],
  "outputs": ["final/test-design-report.md", "final/automation-report.md"]
}
```

`packaging/dsh/lib/tools.js`：

- `atd_render_doc` 增加可选 `kind`、`baseline_dir` 参数。
- `buildArgs` 在有值时追加 `--kind` 与 `--baseline-dir`。

- [ ] **Step 4: 运行测试与既有渲染测试**

```bash
node --import tsx --test --test-concurrency=1 \
  tools/atd/tests/test_cli_render_automation.test.ts \
  tools/atd/tests/test_full_pipeline.test.ts
```
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/cli.ts tools/atd/tool_contract.json packaging/dsh/lib/tools.js \
  tools/atd/tests/test_cli_render_automation.test.ts
git commit -m "feat(atd): add render-doc kind and baseline options"
```

---

### Task 4: 控制台报告读取模块与路由

**Files:**
- Create: `console/src/reports.ts`
- Create: `console/src/routes/reports.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/reports.test.ts`

**Interfaces:**
- Consumes: `console/src/routes/artifacts.ts` 的 `runDirFor`；`console/src/errors.ts` 的 `HttpError`。
- Produces:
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
  ): Promise<(RunReportSummary & { markdown: string | null }) | null>;
  ```

- [ ] **Step 1: 写失败测试**

`console/test/reports.test.ts` 构造临时 root：

- `run.json` 同时含 `workflow_plan.steps`（`first-design` + `automation`）和 `capability_profile.automation.scope = full`。
- 写 `final/test-design-report.md` 与 `final/automation-report.md`。
- `GET /api/runs/P1/RUN-1/reports`：200，两项 kind 为 `design`/`automation`，`available: true`，gateId 为 `G5`/`E-G5`。
- `GET .../reports/design`：200，`markdown` 包含文件内容。
- 删除自动化报告：列表 `available: false`，正文 `markdown: null`。
- 只有设计报告时 `GET .../reports/automation`：404。
- `GET .../reports/bogus`：400。
- 写 2 MiB + 1 字节报告：413 `report_too_large`。
- run 不存在：404；run id 含 traversal：400。

同时增加一个旧 run 用例：无 `workflow_plan`，`dag: first-design` + `capability_profile.automation.scope: full`，应推断出两份报告；`scope: incremental` 时自动化 gateId 为 `E-C-G5`。

- [ ] **Step 2: 运行测试确认失败**

```bash
node --import tsx --test console/test/reports.test.ts
```
Expected: FAIL（路由不存在）。

- [ ] **Step 3: 实现 `console/src/reports.ts`**

推断规则按 Spec §2：

- 读 `run.json`；失败按 `{}` 处理。
- `steps = run.workflow_plan?.steps ?? []`。
- `designExpected = steps 含 first-design/change || run.dag 含 first-design/change || 没有任何自动化信号`。
- `automationExpected = steps 含 automation/automation-change || capability_profile.automation.enabled && scope !== 'off' || artifacts 下存在任一自动化产物 || run.dag 为 automation/automation-change`。
- 设计 gate：change 信号 → `C-G4`，否则 `G5`。
- 自动化 gate：automation-change 信号或 `scope === 'incremental'` 或存在 `automation-change-set.json` → `E-C-G5`，否则 `E-G5`。
- 固定文件名与标题：

```ts
const REPORTS = {
  design: { filename: 'test-design-report.md', title: '测试设计报告' },
  automation: { filename: 'automation-report.md', title: '自动化测试报告' },
};
```

- `stat` 文件；存在则 `available: true`、`generatedAt` 为 mtime ISO。
- `readRunReport` 先调用 `listRunReports`；kind 不在预期列表返回 `null`；文件不存在返回 `markdown: null`；`stat.size > 2 * 1024 * 1024` 抛 `HttpError(413, 'report_too_large', ...)`；读取失败抛 500。

- [ ] **Step 4: 实现路由并注册**

`console/src/routes/reports.ts`：

```ts
app.get('/api/runs/:projectId/:runId/reports', ...)
app.get('/api/runs/:projectId/:runId/reports/:kind', ...)
```

- kind 只接受 `design|automation`，否则 `HttpError(400, 'invalid_report_kind', ...)`。
- `readRunReport` 返回 `null` → `HttpError(404, 'report_not_expected', ...)`。
- 在 `console/src/app.ts` 注册 `reportRoutes`。

- [ ] **Step 5: 运行测试确认通过**

```bash
node --import tsx --test console/test/reports.test.ts
```
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add console/src/reports.ts console/src/routes/reports.ts console/src/app.ts \
  console/test/reports.test.ts
git commit -m "feat(console): expose run reports api"
```

---

### Task 5: 列表与工作台的 `hasReport`

**Files:**
- Modify: `console/src/runStore.ts`
- Modify: `console/src/workbench.ts`
- Modify: `console/test/runs.test.ts`
- Modify: `console/test/workbench.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `listRunReports(runDir)`。
- Produces: `RunListItem.hasReport: boolean`、`CompletedRun.hasReport: boolean`。

- [ ] **Step 1: 写失败测试**

- `console/test/runs.test.ts`：在 fixture run 的 `final/test-design-report.md` 写入任意内容；`GET /api/runs` 的 item `hasReport === true`。再加一个无报告的 run，`hasReport === false`。
- `console/test/workbench.test.ts`：在已完成 `RUN-2` 的 `final/automation-report.md` 写入内容；`view.completed[0].hasReport === true`。另建无报告完成 run 断言 `false`。

- [ ] **Step 2: 运行测试确认失败**

```bash
node --import tsx --test console/test/runs.test.ts
node --import tsx --test console/test/workbench.test.ts
```
Expected: FAIL（字段缺失）。

- [ ] **Step 3: 实现**

- `RunListItem` 增加 `hasReport: boolean`；`listRuns` 对每个 run 调 `listRunReports(join(runsDir, run.name))`，`hasReport = reports.some((report) => report.available)`。
- `CompletedRun` 增加 `hasReport: boolean`；`workbenchView` 对 `COMPLETED_STATES` 的 run 构造 `join(config.root, 'projects', project_id, 'runs', run_id)`，调 `listRunReports`；异常时 `false`。

- [ ] **Step 4: 运行测试确认通过**

```bash
node --import tsx --test console/test/runs.test.ts
node --import tsx --test console/test/workbench.test.ts
```
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/src/runStore.ts console/src/workbench.ts \
  console/test/runs.test.ts console/test/workbench.test.ts
git commit -m "feat(console): flag runs with final reports"
```

---

### Task 6: 前端类型、API 与 Markdown 表格

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Modify: `console/web/src/features/product/MarkdownPreview.tsx`
- Test: `console/web/src/features/product/MarkdownPreview.test.tsx`

**Interfaces:**
- Consumes: Task 4 的 API 形状。
- Produces:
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
  export interface RunReportDetail extends RunReportSummary {
    markdown: string | null;
  }
  export function getRunReports(projectId: string, runId: string): Promise<{ items: RunReportSummary[] }>;
  export function getRunReport(projectId: string, runId: string, kind: ReportKind): Promise<RunReportDetail>;
  ```
- `RunListItem`、`CompletedRun` 增加 `hasReport: boolean`。

- [ ] **Step 1: 写失败测试**

`MarkdownPreview.test.tsx`：

```tsx
renderWithProviders(
  <MarkdownPreview source={'| ID | 值 |\n|---|---|\n| A | a\\|b |\n| B | x<br>y |\n'} />,
);
expect(screen.getByRole('table')).toBeInTheDocument();
expect(screen.getByRole('columnheader', { name: 'ID' })).toBeInTheDocument();
expect(screen.getByRole('cell', { name: 'a|b' })).toBeInTheDocument();
const cell = screen.getByRole('cell', { name: /xy/ });
expect(cell.querySelector('br')).not.toBeNull();
```

再加实体测试：`| A | &lt;script&gt;alert(1)&lt;/script&gt; |` 渲染为文本，`container.querySelector('script')` 为 null。

- [ ] **Step 2: 运行测试确认失败**

```bash
npm --prefix console/web test -- src/features/product/MarkdownPreview.test.tsx
```
Expected: FAIL（没有 table 渲染）。

- [ ] **Step 3: 实现表格渲染**

在 `MarkdownPreview` 的逐行循环中：

- 以 `line.trim().startsWith('|')` 收集连续表格行。
- 第二行每个单元格匹配 `/^:?-{3,}:?$/` 时作为分隔行。
- 拆分单元格时保留 `\|` 转义：按未转义的 `|` 分割，再把 `\|` 还原为 `|`。
- 渲染：

```tsx
<div className="overflow-x-auto">
  <table className="w-full border-collapse text-[12.5px]">
    <thead>...</thead>
    <tbody>...</tbody>
  </table>
</div>
```

- 单元格文本：先还原 `&lt; &gt; &amp; &quot; &#39;`，再按 `<br>` 分割，插入 `<br />`；不使用 `dangerouslySetInnerHTML`。

类型与 endpoints：

- 在 `types.ts` 增加上述接口与 `hasReport` 字段。
- 在 `endpoints.ts` 增加 `getRunReports`、`getRunReport`，使用 `runPath`。

- [ ] **Step 4: 运行前端测试与类型检查**

```bash
npm --prefix console/web test -- src/features/product/MarkdownPreview.test.tsx
npm --prefix console/web run build
```
Expected: 测试 PASS，构建成功。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/api/types.ts console/web/src/api/endpoints.ts \
  console/web/src/features/product/MarkdownPreview.tsx \
  console/web/src/features/product/MarkdownPreview.test.tsx
git commit -m "feat(console-web): add report types and markdown tables"
```

---

### Task 7: 报告视图与运行详情标签

**Files:**
- Create: `console/web/src/features/run/RunReportView.tsx`
- Create: `console/web/src/features/run/RunReportView.test.tsx`
- Modify: `console/web/src/features/run/RunDetailPage.tsx`
- Modify: `console/web/src/features/run/run.test.tsx`

**Interfaces:**
- Consumes: Task 6 的 `getRunReports`、`getRunReport`、`RunReportSummary`；`RunStatus.gates`。
- Produces: `<RunReportView projectId={string} runId={string} status={RunStatus} />`；运行详情新增 `report` 标签与路由。

- [ ] **Step 1: 写失败测试**

`RunReportView.test.tsx` 用 MSW 提供：

- `/api/runs/P1/RUN-1/reports` 返回两项（design + automation，均 available）。
- `/api/runs/P1/RUN-1/reports/design` 返回 `markdown: '# 测试设计报告\n\n内容'`。
- `/api/runs/P1/RUN-1/reports/automation` 返回 `markdown: '# 自动化测试报告\n\n自动化内容'`。
- `status.gates` 为 `{ G5: 'pass', 'E-G5': 'pass' }`。

断言：

- 默认显示“测试设计报告”内容。
- 点击“自动化测试报告”后显示“自动化内容”。
- `status.gates['E-G5'] = 'fail'` 时显示“报告不可作为交付”。
- 两份都 `available: false` 时显示“报告尚未生成”，并包含文件名。
- 点击“源文件”显示原始 Markdown 文本。

`run.test.tsx`：

- 标签断言列表增加 `'报告'`。
- 新增用例：访问 `/runs/P1/RUN-1/report`，mock 报告 API，断言“报告”标签选中并渲染报告标题。

- [ ] **Step 2: 运行测试确认失败**

```bash
npm --prefix console/web test -- src/features/run/RunReportView.test.tsx src/features/run/run.test.tsx
```
Expected: FAIL（组件/标签不存在）。

- [ ] **Step 3: 实现 `RunReportView`**

- `useQuery` 拉列表；`selected` state 保存当前 kind。
- `activeKind = selected ?? 第一份 available 的 kind ?? items[0]?.kind`。
- 用 `useQuery(['run-report', projectId, runId, activeKind], ...)` 拉正文，只有 `activeKind` 存在时启用。
- 两份报告时渲染两个分段按钮（`aria-pressed`），文案为“测试设计报告”“自动化测试报告”。
- 顶部：标题、文件名、生成时间、`status.gates[summary.gateId]` 徽标。
- 门禁值不是 `pass` 时渲染警示横幅“最终门禁未通过，报告不可作为交付”。
- 工具栏三个按钮：“阅读”“源文件”“下载”。
- 下载：

```ts
const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
const url = URL.createObjectURL(blob);
const anchor = document.createElement('a');
anchor.href = url;
anchor.download = summary.filename;
anchor.click();
URL.revokeObjectURL(url);
```

- 缺失空态：“报告尚未生成”，并显示预期文件名。

- [ ] **Step 4: 接入运行详情**

- `TAB_IDS` 改为 `['overview', 'report', 'review', 'artifacts', 'gates', 'waivers', 'logs']`。
- tabs 数组在“概览”后增加 `{ id: 'report', label: '报告' }`。
- Routes 增加 `path="report"`，传入 `projectId`、`runId`、`status`。

- [ ] **Step 5: 运行测试确认通过**

```bash
npm --prefix console/web test -- src/features/run/RunReportView.test.tsx src/features/run/run.test.tsx
```
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add console/web/src/features/run/RunReportView.tsx \
  console/web/src/features/run/RunReportView.test.tsx \
  console/web/src/features/run/RunDetailPage.tsx \
  console/web/src/features/run/run.test.tsx
git commit -m "feat(console-web): add run report tab"
```

---

### Task 8: 运行列表与工作台报告入口

**Files:**
- Modify: `console/web/src/features/run/RunListPage.tsx`
- Modify: `console/web/src/features/run/run.test.tsx`（fixtures 与列表用例）
- Modify: `console/web/src/features/run/run-list-signals.test.tsx`（fixtures）
- Modify: `console/web/src/features/workbench/WorkbenchPage.tsx`
- Modify: `console/web/src/features/workbench/workbench.test.tsx`

**Interfaces:**
- Consumes: Task 6 的 `hasReport` 字段。
- Produces: 有报告时的 `/runs/:projectId/:runId/report` 链接。

- [ ] **Step 1: 写失败测试**

- `run.test.tsx`：`RUN_1.hasReport = true`、`RUN_2.hasReport = false`；列表渲染后 `RUN-1` 行存在链接“报告”，href 为 `/runs/P1/RUN-1/report`；`RUN-2` 行不存在“报告”链接。
- `workbench.test.tsx`：已完成 run 的 fixture 增加 `hasReport: true`；断言“最近完成”卡片存在“报告”链接，href 指向 `/runs/.../report`。
- 更新所有 `RunListItem` / `CompletedRun` fixture 加 `hasReport` 字段，避免类型错误。

- [ ] **Step 2: 运行测试确认失败**

```bash
npm --prefix console/web test -- src/features/run/run.test.tsx src/features/workbench/workbench.test.tsx
```
Expected: FAIL（没有报告链接）。

- [ ] **Step 3: 实现**

- `RunListPage` 的运行单元格：在运行 ID 的 `<Link>` 之后，`item.hasReport` 为 true 时渲染

```tsx
<Link to={`${runDetailPath(item)}/report`} className="...">报告</Link>
```

- `WorkbenchPage` 的“最近完成”行：把整行 `<Link>` 改为容器 `<div>`，内部保留主链接（进入运行概览）与 `run.hasReport` 时的次级“报告”链接，避免嵌套 `<Link>`。

- [ ] **Step 4: 运行测试确认通过**

```bash
npm --prefix console/web test -- src/features/run/run.test.tsx src/features/workbench/workbench.test.tsx
```
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunListPage.tsx \
  console/web/src/features/run/run.test.tsx \
  console/web/src/features/run/run-list-signals.test.tsx \
  console/web/src/features/workbench/WorkbenchPage.tsx \
  console/web/src/features/workbench/workbench.test.tsx
git commit -m "feat(console-web): link completed runs to reports"
```

---

### Task 9: 生成链路、DAG 与命令文档

**Files:**
- Modify: `orchestration/dag/automation.yaml`
- Modify: `orchestration/dag/automation-change.yaml`
- Modify: `packaging/claude-code/commands/automate.md`
- Modify: `packaging/claude-code/commands/automation-review.md`
- Modify: `packaging/claude-code/commands/automation-run.md`
- Modify: `packaging/dsh/workflows/automation-change.workflow.js`
- Modify: `docs/automation-commands.md`
- Test: `tools/atd/tests/test_automation_docs.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `render-doc --kind automation --baseline-dir`。
- Produces: 自动化链路在 E-G5/E-C-G5 与封存后实际调用渲染。

- [ ] **Step 1: 写失败测试**

在 `test_automation_docs.test.ts` 增加：

- `automation.yaml` 含 `E13`、`report-render`、`automation-report.md`。
- `automation-change.yaml` 含 `E-C7`、`report-render`、`automation-report.md`。
- `automate.md` 与 `automation-review.md` 含 `render-doc --kind automation` 与 `automation-report.md`。
- `automation-change.workflow.js` 含 `atd_render_doc` 与 `--kind automation`。
- `docs/automation-commands.md` 含 `render-doc --kind automation`。

- [ ] **Step 2: 运行测试确认失败**

```bash
node --import tsx --test --test-concurrency=1 tools/atd/tests/test_automation_docs.test.ts
```
Expected: FAIL（字符串缺失）。

- [ ] **Step 3: 修改 DAG**

`automation.yaml` 在 `E12` 后增加：

```yaml
  - id: E13
    name: report-render
    agent: tool-plane
    depends_on:
      - E11.5
      - E12
    outputs:
      - automation-report.md
```

`automation-change.yaml` 在 `E-C6` 后增加：

```yaml
  - id: E-C7
    name: report-render
    agent: tool-plane
    depends_on:
      - E-C5.5
      - E-C6
    outputs:
      - automation-report.md
```

- [ ] **Step 4: 修改命令文档与工作流**

- `automate.md` §10：E-G5 之后增加第 5 步

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.js" render-doc \
  --run-dir "<run_dir>" --kind automation --baseline-dir "<baseline>"
```

并注明报告路径 `final/automation-report.md`、控制台“报告”标签。把“最终报告”改为报告文件 + 控制台入口。
- `automation-review.md` §5：同样在 E-G5 后追加渲染命令。
- `automation-run.md`：在发布/E-G5 说明处指向上述渲染步骤。
- `automation-change.workflow.js`：在 `seal` 成功后增加 `phase('渲染自动化报告')`，`ask` 提示调用

```
atd_render_doc --run-dir <runDir> --kind automation --baseline-dir <sealedBaseline>
```

并要求返回 `{"status":"pass","report":"<path>"}`；失败时抛错。
- `docs/automation-commands.md`：补一条 `render-doc --kind automation` 说明。

- [ ] **Step 5: 运行测试确认通过**

```bash
node --import tsx --test --test-concurrency=1 tools/atd/tests/test_automation_docs.test.ts
```
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add orchestration/dag/automation.yaml orchestration/dag/automation-change.yaml \
  packaging/claude-code/commands/automate.md \
  packaging/claude-code/commands/automation-review.md \
  packaging/claude-code/commands/automation-run.md \
  packaging/dsh/workflows/automation-change.workflow.js \
  docs/automation-commands.md tools/atd/tests/test_automation_docs.test.ts
git commit -m "docs(atd): render automation report after final gate"
```

---

### Task 10: 全量验证与手工验收

**Files:**
- Verify only; fix files touched above if a check fails.

**Interfaces:**
- Consumes: 全部前置任务。
- Produces: 全绿测试、类型检查、前端构建与可手工验收的控制台。

- [ ] **Step 1: 工具平面测试与类型检查**

```bash
npm run test:atd
npm run typecheck
```
Expected: 全部 PASS。

- [ ] **Step 2: 控制台服务端测试与类型检查**

```bash
npm --prefix console test
npm --prefix console run typecheck
```
Expected: 全部 PASS。

- [ ] **Step 3: 控制台前端测试与构建**

```bash
npm --prefix console/web test
npm --prefix console/web run build
```
Expected: 全部 PASS，Vite 构建成功。

- [ ] **Step 4: 构建工具平面 bundle**

```bash
npm run build:atd
```
Expected: 生成 `tools/atd/dist/cli.js`，退出码 0。

- [ ] **Step 5: 手工验收**

1. 准备一个临时 run，复制自动化 golden artifacts，写 `run.json`（`dag: first-design` + automation profile）。
2. 运行 `render-doc --kind automation --baseline-dir <baseline>`，确认 `final/automation-report.md` 存在。
3. 运行设计渲染，确认 `final/test-design-report.md` 同时存在。
4. 启动控制台，打开 `/runs/<project>/<run>/report`：
   - 两份报告可切换；
   - 阅读 / 源文件 / 下载可用；
   - 把对应门禁改成 `fail`，刷新后出现“不可作为交付”横幅。
5. 确认运行列表与工作台完成态出现“报告”链接。

- [ ] **Step 6: 按仓库既有流程同步控制台构建**

按 `console-plugin-build-sync` 的既有做法：

```bash
npm run build -- --target=claude-code
rsync -a --delete dist/claude-code/ <plugin-cache-version-dir>/
rsync -a --delete dist/claude-code/ /home/emo/orca/projects/test-gen/dist/claude-code/
```

重启控制台（沿用同一 `--token` 与 `--root <product>/.atd`），确认 `/api/runs/<project>/<run>/reports` 返回 200，页面包含新文案。

- [ ] **Step 7: Commit（仅当验证中产生修复）**

```bash
git add -A
git commit -m "fix(atd): address final report verification findings"
```

## Self-Review

- **Spec coverage:** §4 契约 → Task 4/7；§5 自动化渲染 → Task 2/3；§6 生成链路 → Task 3/9；§7 API → Task 4/5；§8 UI → Task 6/7/8；§9 测试 → 各任务 + Task 10。
- **Type consistency:** `ReportKind`、`RunReportSummary`、`RunReportDetail`、`hasReport` 在 Task 4/5/6/7/8 使用同一命名；`render-doc --kind` 与 `atd_render_doc` 参数一致。
- **Review Focus tests:** 合并 run（Task 4/7）、旧 run 推断（Task 4）、缺失自动化产物（Task 2）、门禁失败横幅（Task 7）、不可信表格（Task 2/6）。
