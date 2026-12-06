# 运行详情对齐交互稿 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把运行详情页从旧的「阶段 / 代理 / 产物 / 日志」结构改成交互稿的「阶段条 + 概览 / 评审 / 产物 / 门禁 / 日志」。

**Architecture:** 控制台后端新增两个只读接口：`GET /api/runs/:projectId/:runId/gates` 读取 `gates/<GATE>.json` 与覆盖义务台账，`GET /api/runs/:projectId/:runId/overview` 汇总执行报告、测试点/用例计数和运行 ↔ 需求关联。前端把 `RunDetailPage` 重写为阶段条 + 五个标签，概览使用两列卡片，产物复用现有树/表格组件，门禁新增逐项视图。控制台只展示工具面写入的数据，不重算门禁或覆盖结论。

**Tech Stack:** Node 20 + TypeScript + Fastify 后端；React 19 + Vite + TypeScript + TanStack Query 前端；后端测试用 `node:test` + `tsx`，前端测试用 Vitest + Testing Library + MSW。

**Spec:** `docs/superpowers/specs/2026-12-05-console-product-workspace-design.md` §5.3（运行详情）。
**Prototype:** `docs/superpowers/prototypes/2026-12-05-console-redesign.html` 与 `docs/superpowers/prototypes/shots/` 下的运行页截图。

## Global Constraints

- 控制台只读：不写 `run.json`、`gates/`、`artifacts/`、评审或决策；不重算门禁与覆盖义务。
- 运行详情不展示代理看板；全局 Agents 目录页保留。
- 视图标签固定为：概览 / 评审 / 产物 / 门禁 / 日志。
- 阶段条只表达位置，不兼任导航。
- 所有中文 UI 文案保持中文；机器标识（ID、路径、字段名）保持英文。
- 不新增运行时依赖。
- 每个提交信息末尾追加：`Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 验证命令：
  - 后端单测：`cd console && node --import tsx --test test/<file>.test.ts`
  - 后端全量：`npm --prefix console test`
  - 前端单测：`npm --prefix console/web test -- <path>`
  - 类型检查：`npm --prefix console run typecheck`
  - 前端构建：`npm --prefix console/web run build`

## Review Focus

1. `gates/<GATE>.json` 缺失或损坏：页面仍显示 `run.json` 记录的状态，损坏时给出警告，不崩溃、不编造阻塞项。
2. 没有执行报告、测试点、用例或覆盖义务台账的运行：概览与门禁显示空态或「—」，不伪造 0% 或通过率。
3. 运行 ↔ 需求没有明确入库记录：不按项目名或目录名猜测，「打开需求」不出现。
4. 大执行报告 / 多门禁 / 多覆盖义务：卡片和门禁手风琴不把页面撑出横向滚动；列表在容器内滚动。
5. 旧深链 `/runs/:p/:r/stage` 与 `/runs/:p/:r/agents`：重定向到概览，不落到「未知视图」。

---

## File Structure

**Backend**

- Create `console/src/runGates.ts` — 读取 `run.json.gates`、`gates/*.json`、`coverage-obligation-ir.json`，产出 `GateView`。
- Create `console/src/runOverview.ts` — 汇总执行报告、测试点/用例计数、自动化文件数、运行 ↔ 需求关联，产出 `RunOverview`。
- Modify `console/src/routes/runs.ts` — 注册 `/gates` 与 `/overview` 两个 GET 路由。
- Modify `console/src/workbench.ts` — 门禁深链改到 `/gates`，决策深链改到 `/overview`。
- Create `console/test/run-gates.test.ts`、`console/test/run-overview.test.ts`。

**Frontend API**

- Modify `console/web/src/api/types.ts` — 增加 `GateDetailView`、`CoverageSummaryView`、`GateView`、`ExecutionSummaryView`、`TestPointSummaryView`、`RequirementRefView`、`RunOverviewView`。
- Modify `console/web/src/api/endpoints.ts` — 增加 `getRunGates`、`getRunOverview`。
- Create `console/web/src/api/run-detail-api.test.ts`。

**Frontend features/run**

- Modify `console/web/src/features/run/RunDetailPage.tsx` — 头部操作、阶段条、五标签、旧路径重定向、共享 overview 查询。
- Create `console/web/src/features/run/StageRibbon.tsx` — 横向阶段条。
- Create `console/web/src/features/run/RunOverviewView.tsx` — 概览两列卡片。
- Create `console/web/src/features/run/RunGatesView.tsx` — 门禁汇总、逐道手风琴、G3 覆盖义务。
- Create `console/web/src/features/run/RunArtifactsView.tsx` — 产物总览、测试点/用例切换、产物文件卡片。
- Modify `console/web/src/features/run/RunReviewView.tsx` — 评审对象切换与树形过滤。
- Modify `console/web/src/features/run/ReviewItems.tsx` — 接受 `visibleIds` 过滤。
- Modify `console/web/src/features/artifacts/ArtifactsPanel.tsx` — 导出 `ArtifactPreview` 供文件卡片抽屉复用。
- Create `console/web/src/features/artifacts/ArtifactPreviewDrawer.tsx` — 文件卡片点击后的预览抽屉。
- Modify `console/web/src/ui/Tabs.tsx` — `label` 允许 `ReactNode`，以便标签内放计数徽章。
- Delete（清理任务）：`RunStageView.tsx`、`CurrentPhaseCard.tsx`、`GateStrip.tsx`、`RunAgentsView.tsx`、`AgentsBoard.tsx`、`AgentDrawer.tsx`、`stage.test.tsx`、`agents.test.tsx`。
- Tests：`run.test.tsx`（改）、`overview.test.tsx`（新）、`gates.test.tsx`（新）、`run-artifacts.test.tsx`（新）、`reviews.test.tsx`（改）。

**Docs**

- Modify `console/README.md` — 记录两个新接口与运行详情视图。

---

### Task 1: 门禁详情后端接口

**Files:**
- Create: `console/src/runGates.ts`
- Modify: `console/src/routes/runs.ts`
- Test: `console/test/run-gates.test.ts`

**Interfaces:**
- Consumes: `runDirFor(config, projectId, runId)` from `console/src/routes/artifacts.ts`; `config.root`。
- Produces: `gateView(runDir: string): Promise<GateView>`；路由 `GET /api/runs/:projectId/:runId/gates` 返回 `GateView`。

```ts
export interface GateDetail {
  id: string;
  status: string;
  checked_at: string | null;
  blockers: string[];
  warnings: string[];
}

export interface CoverageObligationRow {
  id: string;
  coverageItem: string;
  riskLevel: string;
  status: string;
  testPointIds: string[];
  testCaseIds: string[];
}

export interface CoverageSummary {
  counts: {
    covered: number;
    waived: number;
    notApplicable: number;
    uncovered: number;
    pending: number;
    stale: number;
  };
  items: CoverageObligationRow[];
}

export interface GateView {
  items: GateDetail[];
  coverage: CoverageSummary | null;
  warnings: string[];
}
```

- [ ] **Step 1: Write the failing test**

`console/test/run-gates.test.ts`：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-gates-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'gates'), { recursive: true });
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-06T00:00:00Z',
      phases: { A1: { status: 'passed' } },
      gates: { G1: 'pass', G3: 'fail' },
    }),
  );
  await writeFile(
    join(runDir, 'gates', 'G3.json'),
    JSON.stringify({
      gate: 'G3',
      status: 'fail',
      blockers: ['missing obligation OBL-1'],
      warnings: ['review later'],
      checked_at: '2026-12-06T01:00:00Z',
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      obligations: [
        {
          obligation_id: 'OBL-1',
          coverage_item: '退款金额边界',
          risk_level: 'HIGH',
          status: 'uncovered',
          covered_by: { test_point_ids: ['TP-1'], test_case_ids: [] },
        },
        {
          obligation_id: 'OBL-2',
          coverage_item: '重复退款',
          risk_level: 'LOW',
          status: 'covered',
          covered_by: { test_point_ids: ['TP-2'], test_case_ids: ['TC-1'] },
        },
      ],
      summary: {},
    }),
  );
  return root;
}

test('gate view reads gate files and coverage obligations', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/gates',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(
    body.items.map((item: { id: string }) => item.id),
    ['G1', 'G3'],
  );
  const g3 = body.items.find((item: { id: string }) => item.id === 'G3');
  assert.equal(g3.status, 'fail');
  assert.deepEqual(g3.blockers, ['missing obligation OBL-1']);
  assert.equal(g3.checked_at, '2026-12-06T01:00:00Z');
  const g1 = body.items.find((item: { id: string }) => item.id === 'G1');
  assert.equal(g1.status, 'pass');
  assert.equal(g1.checked_at, null);
  assert.deepEqual(g1.blockers, []);
  assert.equal(body.coverage.counts.uncovered, 1);
  assert.equal(body.coverage.counts.covered, 1);
  assert.equal(body.coverage.items[0].testPointIds[0], 'TP-1');
  await app.close();
});

test('invalid gate file falls back to run status and reports a warning', async () => {
  const root = await fixture();
  await writeFile(join(root, 'projects', 'P1', 'runs', 'RUN-1', 'gates', 'G3.json'), '{');
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/gates',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.items.find((item: { id: string }) => item.id === 'G3').status, 'fail');
  assert.ok(body.warnings.some((warning: string) => warning.includes('G3.json')));
  await app.close();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && node --import tsx --test test/run-gates.test.ts`
Expected: FAIL because `/api/runs/P1/RUN-1/gates` returns 404.

- [ ] **Step 3: Implement `gateView` and the route**

`console/src/runGates.ts` 要点：
- `GATE_FILE_RE = /^(?:E-)?(?:C-)?G\d+$/`；读取 `run.json` 的 `gates` 键与 `gates/` 目录下匹配的文件名，取并集。
- 排序：先 `G1..G5`，再 `C-G*`，再其余，用 `localeCompare(..., { numeric: true })` 兜底。
- 每个 id 尝试读取 `gates/<id>.json`；成功时取 `status`、`blockers`、`warnings`、`checked_at`，字段类型不对时按缺失处理；失败/损坏时用 `run.json.gates[id]` 作为 `status`，`checked_at: null`，两个数组为空，并把 `${id}.json: <message>` 推入 `warnings`。
- `coverage`：读取 `artifacts/coverage-obligation-ir.json`；缺失 → `null`；损坏 → `null` 并推入 warning。映射 `obligations[]` 时兼容 `obligation_id || id`、`coverage_item`、`risk_level`、`status`、`covered_by.test_point_ids/test_case_ids`。
- 计数映射：`point_covered` → covered，`not_applicable_proposed` → notApplicable，其余按原状态名归入对应桶；未知状态不计数。

`console/src/routes/runs.ts` 增加：

```ts
app.get('/api/runs/:projectId/:runId/gates', async (request) => {
  const { projectId, runId } = request.params as { projectId: string; runId: string };
  const runDir = await runDirFor(config, projectId, runId);
  return gateView(runDir);
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && node --import tsx --test test/run-gates.test.ts`
Expected: PASS（2 tests）。

- [ ] **Step 5: Commit**

```bash
git add console/src/runGates.ts console/src/routes/runs.ts console/test/run-gates.test.ts
git commit -m "feat(console): expose gate details and coverage obligations" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 运行概览后端接口

**Files:**
- Create: `console/src/runOverview.ts`
- Modify: `console/src/routes/runs.ts`
- Test: `console/test/run-overview.test.ts`

**Interfaces:**
- Consumes: `runDirFor`；`config.productRoot`、`config.productDirs`。
- Produces: `runOverview(config: ConsoleConfig, runDir: string): Promise<RunOverview>`；路由 `GET /api/runs/:projectId/:runId/overview`。

```ts
export interface ExecutionModuleSummary {
  name: string;
  total: number;
  passed: number;
  failed: number;
}

export interface ExecutionFailure {
  caseId: string;
  message: string | null;
}

export interface ExecutionSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  error: number;
  blocked: number;
  passRate: number;
  coverageRate: number | null;
  modules: ExecutionModuleSummary[];
  failures: ExecutionFailure[];
  reportPaths: string[];
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number;
}

export interface TestPointSummary {
  total: number;
  covered: number;
  notApplicable: number;
  uncovered: number;
}

export interface RequirementRef {
  path: string;
  name: string;
}

export interface RunOverview {
  execution: ExecutionSummary | null;
  testPoints: TestPointSummary | null;
  testCaseCount: number | null;
  automationFileCount: number | null;
  requirement: RequirementRef | null;
  warnings: string[];
}
```

- [ ] **Step 1: Write the failing test**

`console/test/run-overview.test.ts`：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-overview-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-06T00:00:00Z',
      phases: { A6: { status: 'running' } },
      gates: { G3: 'pass' },
      inputs: [{ path: join(root, 'specs', '别的需求', 'doc.md'), name: 'doc.md', size: 1, sha256: 'sha256:' + 'a'.repeat(64) }],
      requirement: '交易/订单退款',
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'execution-report-ir.json'),
    JSON.stringify({
      artifact_type: 'execution_report_ir',
      runs: [
        {
          run_id: 'RUN-A',
          started_at: '2026-12-06T01:00:00Z',
          finished_at: '2026-12-06T01:02:00Z',
          results: [
            { case_id: 'TC-1', code_artifact: 'a.py', status: 'passed', duration_ms: 100, message: null },
            { case_id: 'TC-2', code_artifact: 'b.py', status: 'failed', duration_ms: 200, message: 'assert failed' },
            { case_id: 'TC-3', code_artifact: 'c.py', status: 'skipped', duration_ms: 0, message: null },
          ],
          artifacts: [{ kind: 'junit', path: 'artifacts/execution/junit.xml', hash: null }],
        },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      test_cases: [
        { case_id: 'TC-1', module: '退款流程' },
        { case_id: 'TC-2', module: '退款金额' },
        { case_id: 'TC-3', module: '退款金额' },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'test-point-ir.json'),
    JSON.stringify({
      test_points: [
        { id: 'TP-1', status: 'covered' },
        { id: 'TP-2', status: 'not_applicable' },
        { id: 'TP-3', status: 'uncovered' },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'automation-coverage-ir.json'),
    JSON.stringify({ artifact_type: 'automation_coverage_ir', summary: { total: 4, verified: 2 } }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'code-manifest.json'),
    JSON.stringify({ artifact_type: 'code_manifest', files: [{ path: 'a.py' }, { path: 'b.py' }] }),
  );
  return root;
}

test('overview summarizes execution, artifacts, and explicit requirement', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN, productRoot: root }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/overview',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.execution.total, 3);
  assert.equal(body.execution.passed, 1);
  assert.equal(body.execution.failed, 1);
  assert.equal(body.execution.skipped, 1);
  assert.equal(body.execution.passRate, 33);
  assert.equal(body.execution.coverageRate, 50);
  const flow = body.execution.modules.find((m: { name: string }) => m.name === '退款流程');
  const amount = body.execution.modules.find((m: { name: string }) => m.name === '退款金额');
  assert.deepEqual(flow, { name: '退款流程', total: 1, passed: 1, failed: 0 });
  assert.deepEqual(amount, { name: '退款金额', total: 2, passed: 0, failed: 1 });
  assert.deepEqual(body.execution.failures, [{ caseId: 'TC-2', message: 'assert failed' }]);
  assert.ok(body.execution.reportPaths.includes('artifacts/execution/junit.xml'));
  assert.deepEqual(body.testPoints, { total: 3, covered: 1, notApplicable: 1, uncovered: 1 });
  assert.equal(body.testCaseCount, 3);
  assert.equal(body.automationFileCount, 2);
  assert.deepEqual(body.requirement, { path: '交易/订单退款', name: '订单退款' });
  await app.close();
});

test('overview does not infer a requirement from run input paths', async () => {
  const root = await fixture();
  const runPath = join(root, 'projects', 'P1', 'runs', 'RUN-1', 'run.json');
  const run = JSON.parse(await readFile(runPath, 'utf8'));
  delete run.requirement;
  await writeFile(runPath, JSON.stringify(run));
  const app = buildServer(loadConfig({ root, token: TOKEN, productRoot: root }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/overview',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.json().requirement, null);
  await app.close();
});

test('missing optional artifacts produce nulls, not fake data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-overview-empty-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({ run_id: 'RUN-1', project_id: 'P1', dag: 'first-design', state: 'running', created_at: '', phases: {}, gates: {} }),
  );
  const app = buildServer(loadConfig({ root, token: TOKEN, productRoot: root }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/overview',
    headers: { 'x-atd-token': TOKEN },
  });
  const body = response.json();
  assert.equal(body.execution, null);
  assert.equal(body.testPoints, null);
  assert.equal(body.testCaseCount, null);
  assert.equal(body.requirement, null);
  await app.close();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && node --import tsx --test test/run-overview.test.ts`
Expected: FAIL because the route does not exist.

- [ ] **Step 3: Implement `runOverview` and the route**

`console/src/runOverview.ts` 要点：
- 安全读取 `runDir/artifacts/<file>.json`：`ENOENT` → `null` 且不警告；JSON 损坏 → `null` 并把 `<file>: invalid JSON` 推入 `warnings`。
- 执行报告：遍历 `runs[].results[]`；`passed` / `failed` / `skipped` / `error` / `blocked` 分别计数；`failed` 统计口径为 `failed + error + blocked`；`passRate = Math.round(passed / total * 100)`，`total === 0` 时 0。
- 模块分布：读 `test-case-ir.json` 建立 `case_id -> module`；按模块聚合 `total/passed/failed`，按模块名 `localeCompare('zh-CN', { numeric: true })` 排序；未匹配到模块的归入 `未分模块`。
- 失败列表：`status` 为 `failed/error/blocked` 的 `{ caseId, message }`。
- 覆盖比例：读 `automation-coverage-ir.json` 的 `summary.total/verified`；`total > 0` → `Math.round(verified / total * 100)`，否则 `null`。
- 报告路径：`runs[].artifacts[].path` 去重；若存在执行报告文件，加入 `artifacts/execution-report-ir.json`。
- 时间：`startedAt` 取最小 `started_at`，`finishedAt` 取最大 `finished_at`，`durationMs` 为结果 `duration_ms` 之和。
- 测试点：读 `test-point-ir.json`；`covered` = `covered|point_covered`，`notApplicable` = `not_applicable|not_applicable_proposed`，`uncovered = max(0, total - covered - notApplicable)`。
- `testCaseCount` = `test-case-ir.json.test_cases.length`；缺失 → `null`。
- `automationFileCount` = `code-manifest.json.files.length`；缺失 → `null`。
- 需求关联：只读显式字段 `run.json.requirement_path`、`run.json.requirement`、`run.json.ingest.requirement_path`、`run.json.ingest.requirement`。都没有 → `null`。**不读取 `inputs` 或路径猜测**（规格 §5.4 明确「不按项目或目录名猜测」）。
- `name` = `path` 最后一段。

`console/src/routes/runs.ts` 增加：

```ts
app.get('/api/runs/:projectId/:runId/overview', async (request) => {
  const { projectId, runId } = request.params as { projectId: string; runId: string };
  const runDir = await runDirFor(config, projectId, runId);
  return runOverview(config, runDir);
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && node --import tsx --test test/run-overview.test.ts`
Expected: PASS（3 tests）。

- [ ] **Step 5: Commit**

```bash
git add console/src/runOverview.ts console/src/routes/runs.ts console/test/run-overview.test.ts
git commit -m "feat(console): aggregate run overview data" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 前端 API 类型与请求函数

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Test: `console/web/src/api/run-detail-api.test.ts`

**Interfaces:**
- Consumes: Task 1/2 的路由响应。
- Produces:
  - `getRunGates(projectId: string, runId: string): Promise<GateViewView>`
  - `getRunOverview(projectId: string, runId: string): Promise<RunOverviewView>`

- [ ] **Step 1: Write the failing test**

`console/web/src/api/run-detail-api.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { getRunGates, getRunOverview } from './endpoints';

describe('run detail API', () => {
  it('loads gate details', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({
          items: [
            { id: 'G3', status: 'fail', checked_at: null, blockers: ['b'], warnings: [] },
          ],
          coverage: null,
          warnings: [],
        }),
      ),
    );
    const data = await getRunGates('P1', 'RUN-1');
    expect(data.items[0].id).toBe('G3');
  });

  it('loads the run overview', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/overview', () =>
        HttpResponse.json({
          execution: null,
          testPoints: null,
          testCaseCount: null,
          automationFileCount: null,
          requirement: { path: '交易/退款', name: '退款' },
          warnings: [],
        }),
      ),
    );
    const data = await getRunOverview('P1', 'RUN-1');
    expect(data.requirement?.path).toBe('交易/退款');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix console/web test -- src/api/run-detail-api.test.ts`
Expected: FAIL because `getRunGates` / `getRunOverview` are not exported.

- [ ] **Step 3: Add types and endpoint functions**

在 `types.ts` 增加与 Task 1/2 同构的 `GateDetailView`、`CoverageObligationRowView`、`CoverageSummaryView`、`GateView`、`ExecutionModuleSummaryView`、`ExecutionFailureView`、`ExecutionSummaryView`、`TestPointSummaryView`、`RequirementRefView`、`RunOverviewView`。前端类型逐字段镜像后端 JSON：`checked_at` 保持 snake_case，`testPointIds` / `coverageItem` 等保持后端产出的 camelCase。`endpoints.ts` 直接返回 JSON，不做二次映射。

`endpoints.ts`：

```ts
export function getRunGates(projectId: string, runId: string): Promise<GateView> {
  return apiGet(`${runPath(projectId, runId)}/gates`);
}

export function getRunOverview(projectId: string, runId: string): Promise<RunOverviewView> {
  return apiGet(`${runPath(projectId, runId)}/overview`);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix console/web test -- src/api/run-detail-api.test.ts`
Expected: PASS（2 tests）。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/api/types.ts console/web/src/api/endpoints.ts console/web/src/api/run-detail-api.test.ts
git commit -m "feat(console-web): add run gate and overview API" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 运行详情外壳、阶段条、头部与旧路径重定向

**Files:**
- Modify: `console/web/src/features/run/RunDetailPage.tsx`
- Create: `console/web/src/features/run/StageRibbon.tsx`
- Modify: `console/web/src/ui/Tabs.tsx`
- Modify: `console/src/workbench.ts`
- Modify: `console/test/workbench.test.ts`
- Test: `console/web/src/features/run/run.test.tsx`

**Interfaces:**
- Consumes: `getRunOverview`、`getCapabilities`、`copyText`。
- Produces:
  - `StageRibbon({ status, pipeline }: { status: RunStatus; pipeline: CapabilitiesView['pipelines'][number] | null })`
  - `RunDetailPage` 在 URL 段为 `overview/review/artifacts/gates/logs` 时渲染对应内容；`stage`/`agents` 重定向到 `overview`。

- [ ] **Step 1: Write the failing tests**

更新 `run.test.tsx` 的 `RunDetailPage` 部分：

```tsx
it('renders the prototype tabs, stage ribbon, and header actions', async () => {
  server.use(
    http.get('/api/runs/P1/RUN-1', () =>
      HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
    ),
    http.get('/api/runs/P1/RUN-1/overview', () =>
      HttpResponse.json({
        execution: null,
        testPoints: null,
        testCaseCount: null,
        automationFileCount: null,
        requirement: { path: '交易/退款', name: '退款' },
        warnings: [],
      }),
    ),
    http.get('/api/capabilities', () =>
      HttpResponse.json({
        pipelines: [
          {
            id: 'first-design',
            description: '',
            phases: [
              { id: 'A1', name: 'requirement-analysis', agent: 'a', dependsOn: [], gates: ['G1'] },
              { id: 'A5', name: 'test-point-design', agent: 'b', dependsOn: ['A1'], gates: ['G3'] },
            ],
          },
        ],
        skills: [],
        methods: [],
        agents: [],
        rulesSummary: { total: 0, byScope: {}, byType: {} },
      }),
    ),
  );

  renderDetail('/runs/P1/RUN-1');

  for (const label of ['概览', '评审', '产物', '门禁', '日志']) {
    expect(await screen.findByRole('tab', { name: label })).toBeInTheDocument();
  }
  expect(screen.queryByRole('tab', { name: '代理' })).not.toBeInTheDocument();
  expect(await screen.findByText('A1 需求分析')).toBeInTheDocument();
  expect(screen.getByText('A5 测试点设计')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '打开需求' })).toHaveAttribute(
    'href',
    '/product/requirement?path=%E4%BA%A4%E6%98%93%2F%E9%80%80%E6%AC%BE',
  );
  expect(screen.getByRole('button', { name: '复制继续命令' })).toBeInTheDocument();
});

it('redirects the legacy stage URL to overview', async () => {
  server.use(
    http.get('/api/runs/P1/RUN-1', () =>
      HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
    ),
    http.get('/api/runs/P1/RUN-1/overview', () =>
      HttpResponse.json({
        execution: null, testPoints: null, testCaseCount: null,
        automationFileCount: null, requirement: null, warnings: [],
      }),
    ),
    http.get('/api/capabilities', () =>
      HttpResponse.json({ pipelines: [], skills: [], methods: [], agents: [], rulesSummary: { total: 0, byScope: {}, byType: {} } }),
    ),
  );

  renderDetail('/runs/P1/RUN-1/stage');
  expect(await screen.findByRole('tab', { name: '概览' })).toHaveAttribute('aria-selected', 'true');
});

it('redirects the removed agents URL to overview', async () => {
  server.use(
    http.get('/api/runs/P1/RUN-1', () =>
      HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
    ),
    http.get('/api/runs/P1/RUN-1/overview', () =>
      HttpResponse.json({
        execution: null, testPoints: null, testCaseCount: null,
        automationFileCount: null, requirement: null, warnings: [],
      }),
    ),
    http.get('/api/capabilities', () =>
      HttpResponse.json({ pipelines: [], skills: [], methods: [], agents: [], rulesSummary: { total: 0, byScope: {}, byType: {} } }),
    ),
  );

  renderDetail('/runs/P1/RUN-1/agents');
  expect(await screen.findByRole('tab', { name: '概览' })).toHaveAttribute('aria-selected', 'true');
});
```

更新旧的「四个 tab」与「产物 tab」测试：
- 删除 `vi.mock('../artifacts', ...)` 的测试替身。
- 「产物」标签测试改为断言 `RunArtifactsView` 的「运行产物」标题；为 `getArtifacts`、`getRunOverview`、`getTestPoints`、`getTestCases`、`getTree` 提供最小 MSW 响应。
- 未知段（例如 `/runs/P1/RUN-1/nope`）仍渲染「未知视图」空态。

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix console/web test -- src/features/run/run.test.tsx`
Expected: FAIL（缺少「概览 / 评审 / 产物 / 门禁 / 日志」、阶段条、头部操作）。

- [ ] **Step 3: Implement the shell and ribbon**

- `Tabs.tsx`：`TabItem.label` 改为 `ReactNode`；其余不变。
- `StageRibbon.tsx`：
  - 输入 `status` 与 `pipeline`。
  - 有 `pipeline` 时用 `pipeline.phases`；否则用 `phaseIds(status)` 生成 `{ id, name: id, gates: [] }`。
  - 每个 chip 显示 `${id} ${PHASE_LABELS[name] ?? name}`，状态用 `statusLabel(status.phases[id]?.status ?? 'pending')`，所属门禁用 `gateStatusLabel(status.gates[gate])`。
  - 当前阶段（`status.current_phase`）加 `ring`/强调色；chip 不是按钮或链接。
  - 使用 `flex gap-2 overflow-x-auto`，每个 chip `shrink-0`，避免窄屏撑破。
- `RunDetailPage.tsx`：
  - `TAB_IDS = ['overview','review','artifacts','gates','logs']`。
  - 标签固定五项；`review` 标签在有 `pending_reviews` 时显示 `评审 N`；`gates` 标签在有 `fail/failed/blocked` 时显示 `门禁 N`。
  - 增加 `useQuery({ queryKey: ['run-overview', projectId, runId], queryFn: () => getRunOverview(projectId, runId) })`，供头部与概览/产物视图共享。
  - 增加 `useQuery({ queryKey: ['capabilities'], queryFn: getCapabilities })`，按 `status.dag` 选 pipeline；失败时传 `null`。
  - 头部描述保留现有 `项目：… · DAG：… · 最近更新：…` 格式，避免无关断言漂移。
  - 头部 actions：状态 Badge；`overview.requirement` 存在时渲染 `Link`「打开需求」到 `/product/requirement?path=<encodeURIComponent(path)>`；始终渲染「复制继续命令」按钮，点击复制 `继续运行 ${status.run_id}。run 目录：${runDir}`，成功后按钮文案短暂变为「已复制」。
  - 在标签上方渲染 `<StageRibbon status={status} pipeline={pipeline} />`。
  - 旧段 `stage` / `agents`：在加载/错误检查之后、渲染主体之前 `return <Navigate to={`${basePath}/overview`} replace />;`。
  - 路由：`index` 与 `overview` → `RunOverviewView`；`review` → `RunReviewView`；`artifacts` → `RunArtifactsView`；`gates` → `RunGatesView`；`logs` → `RunLogsView`。
- `console/src/workbench.ts`：门禁深链 `runHref(..., 'gates')`，决策深链 `runHref(..., 'overview')`；同步修改 `console/test/workbench.test.ts` 的期望。

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix console/web test -- src/features/run/run.test.tsx`
Run: `cd console && node --import tsx --test test/workbench.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunDetailPage.tsx console/web/src/features/run/StageRibbon.tsx console/web/src/features/run/run.test.tsx console/web/src/ui/Tabs.tsx console/src/workbench.ts console/test/workbench.test.ts
git commit -m "feat(console-web): restructure run detail shell" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 概览视图

**Files:**
- Create: `console/web/src/features/run/RunOverviewView.tsx`
- Test: `console/web/src/features/run/overview.test.tsx`

**Interfaces:**
- Consumes: `RunStatus`、`RunOverviewView`。
- Produces: `RunOverviewView({ status, overview }: { status: RunStatus; overview: RunOverviewView | undefined })`。

- [ ] **Step 1: Write the failing test**

`overview.test.tsx`：

```tsx
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import type { RunOverviewView as Overview, RunStatus } from '../../api/types';
import { renderWithProviders } from '../../test/render';
import { RunOverviewView } from './RunOverviewView';

const STATUS: RunStatus = {
  run_id: 'RUN-1', project_id: 'P1', dag: 'first-design', state: 'running',
  current_phase: 'A6', active_phases: ['A6'],
  phases: { A6: { status: 'running' } },
  gates: { G1: 'pass', G2: 'pass', G3: 'pass', G4: 'pending' },
  progress: { total_modules: 8, finished_modules: 3, running_modules: ['M-3'] },
  pending_decisions: [], decisions: [], decision_errors: [],
  last_event_at: '2026-12-06T02:00:00Z',
};

const OVERVIEW: Overview = {
  execution: {
    total: 12, passed: 9, failed: 3, skipped: 0, error: 0, blocked: 0,
    passRate: 75, coverageRate: 58,
    modules: [{ name: '退款流程', total: 5, passed: 4, failed: 1 }],
    failures: [{ caseId: 'TC-2', message: 'assert failed' }],
    reportPaths: ['artifacts/execution/report.json', 'artifacts/execution/junit.xml'],
    startedAt: '2026-12-06T01:40:00Z', finishedAt: '2026-12-06T01:42:48Z', durationMs: 168000,
  },
  testPoints: { total: 42, covered: 41, notApplicable: 1, uncovered: 0 },
  testCaseCount: 18,
  automationFileCount: 12,
  requirement: null,
  warnings: [],
};

describe('RunOverviewView', () => {
  it('renders current stage, execution, artifact audit, and decisions', () => {
    renderWithProviders(<RunOverviewView status={STATUS} overview={OVERVIEW} />);
    expect(screen.getByText('当前阶段')).toBeInTheDocument();
    expect(screen.getByText('3/8')).toBeInTheDocument();
    expect(screen.getByText('门禁明细')).toBeInTheDocument();
    expect(screen.getByText('执行与报告')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('TC-2')).toBeInTheDocument();
    expect(screen.getByText('产物审核')).toBeInTheDocument();
    expect(screen.getByText('42 条')).toBeInTheDocument();
    expect(screen.getByText('待决策事项')).toBeInTheDocument();
  });

  it('shows execution empty state instead of fabricated numbers', () => {
    renderWithProviders(
      <RunOverviewView status={STATUS} overview={{ ...OVERVIEW, execution: null }} />,
    );
    expect(screen.getByText('本次运行还没有执行报告')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix console/web test -- src/features/run/overview.test.tsx`
Expected: FAIL（组件不存在）。

- [ ] **Step 3: Implement `RunOverviewView`**

- 两列布局：`grid gap-4 lg:grid-cols-2`；左列「当前阶段」「执行与报告」，右列「产物审核」「待决策事项」。
- 当前阶段卡在 `RunOverviewView.tsx` 内部实现；**不要复用** `CurrentPhaseCard` 或 `GateStrip`（它们在 Task 9 删除）。
- 当前阶段卡：阶段名/当前阶段、`finished/total` 模块进度、最近事件时间、门禁 chip 行；右上角「门禁明细」用 `Link` 到 `${basePath}/gates`（通过 `useLocation` 或接收 `gatesHref` prop；实现时从 `useParams` 拼）。
- 执行与报告卡：统计格显示通过率、执行用例、失败、执行覆盖（`coverageRate ?? '—'`）；模块分布用简单占比条；失败行显示 `caseId` 与 `message`；报告路径用 `font-mono` 小字；无报告时显示「本次运行还没有执行报告」。
- 产物审核卡：测试点显示 `42 条` 与 `已覆盖/不适用/未覆盖`；用例显示 `18 条` 与 `待评审/已标问题/已确认`。用例数字从 `status.pending_reviews` / `status.reviews` 的 `stage === 'cases'` 与 `mark_count` 推导；没有评审数据时显示 `—`。
- 待决策卡：复用 `DecisionsPanel`，保持现有决策回答能力。
- 所有数字使用 `text-[var(--text-muted)]` 辅助标签；无数据显示 `—`。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix console/web test -- src/features/run/overview.test.tsx`
Expected: PASS（2 tests）。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunOverviewView.tsx console/web/src/features/run/overview.test.tsx
git commit -m "feat(console-web): add run overview cards" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 门禁视图

**Files:**
- Create: `console/web/src/features/run/RunGatesView.tsx`
- Test: `console/web/src/features/run/gates.test.tsx`

**Interfaces:**
- Consumes: `getRunGates(projectId, runId): Promise<GateView>`。
- Produces: `RunGatesView({ projectId, runId }: { projectId: string; runId: string })`。

- [ ] **Step 1: Write the failing test**

`gates.test.tsx`：

```tsx
import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunGatesView } from './RunGatesView';

describe('RunGatesView', () => {
  it('shows summary, blockers, and coverage obligations', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({
          items: [
            { id: 'G1', status: 'pass', checked_at: null, blockers: [], warnings: [] },
            { id: 'G3', status: 'fail', checked_at: '2026-12-06T01:00:00Z', blockers: ['缺少义务 OBL-1'], warnings: ['提醒项'] },
          ],
          coverage: {
            counts: { covered: 1, waived: 0, notApplicable: 0, uncovered: 1, pending: 0, stale: 0 },
            items: [
              { id: 'OBL-1', coverageItem: '退款金额边界', riskLevel: 'HIGH', status: 'uncovered', testPointIds: [], testCaseIds: [] },
              { id: 'OBL-2', coverageItem: '重复退款', riskLevel: 'LOW', status: 'covered', testPointIds: ['TP-1'], testCaseIds: ['TC-1'] },
            ],
          },
          warnings: [],
        }),
      ),
    );
    renderWithProviders(<RunGatesView projectId="P1" runId="RUN-1" />);
    expect(await screen.findByText('1 通过')).toBeInTheDocument();
    expect(screen.getByText('1 未通过')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /G3/ }));
    expect(screen.getByText('缺少义务 OBL-1')).toBeInTheDocument();
    expect(screen.getByText('提醒项')).toBeInTheDocument();
    expect(screen.getByText('退款金额边界')).toBeInTheDocument();
    expect(screen.getByText(/阻塞 1 项/)).toBeInTheDocument();
  });

  it('shows an explicit empty state when there are no gates', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({ items: [], coverage: null, warnings: [] }),
      ),
    );
    renderWithProviders(<RunGatesView projectId="P1" runId="RUN-1" />);
    expect(await screen.findByText('暂无门禁信息')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix console/web test -- src/features/run/gates.test.tsx`
Expected: FAIL（组件不存在）。

- [ ] **Step 3: Implement `RunGatesView`**

- 顶部汇总卡：通过 / 未通过 / 待定数量，阻塞总数与提醒总数；文案「门禁结果来自工具面写入的 `gates/<GATE>.json`，控制台只展示，不重算。」
- 逐道门禁：每个 `GateDetail` 渲染一个可展开行；摘要行显示 `id`、状态 Badge、`checked_at`（缺失写「未检查」）、阻塞/提醒计数。展开后列出 blockers 与 warnings；没有阻塞项时显示「无阻塞项」。
- G3 覆盖义务：当 `coverage` 存在时渲染表格/列表，列：义务、风险、状态、关联测试点、关联用例；空列表显示 `—`。
- 加载/错误/空态：`Spinner`、`ErrorState`、`EmptyState('暂无门禁信息')`。
- 使用 `useState<string | null>` 控制展开项；默认展开第一个失败门禁（若有）。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix console/web test -- src/features/run/gates.test.tsx`
Expected: PASS（2 tests）。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunGatesView.tsx console/web/src/features/run/gates.test.tsx
git commit -m "feat(console-web): add run gates view" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 产物视图

**Files:**
- Create: `console/web/src/features/run/RunArtifactsView.tsx`
- Create: `console/web/src/features/artifacts/ArtifactPreviewDrawer.tsx`
- Modify: `console/web/src/features/artifacts/ArtifactsPanel.tsx`
- Test: `console/web/src/features/run/run-artifacts.test.tsx`

**Interfaces:**
- Consumes: `getArtifacts`、`getRunOverview` 结果（由 `RunDetailPage` 传入）、`TestPointsView`、`TestCasesView`、`findArtifactKind`。
- Produces:
  - `RunArtifactsView({ projectId, runId, overview }: { projectId: string; runId: string; overview: RunOverviewView | undefined })`
  - `ArtifactPreviewDrawer({ open, onClose, projectId, runId, entry }: { open: boolean; onClose: () => void; projectId: string; runId: string; entry: ArtifactEntry | null })`
  - `ArtifactsPanel.tsx` 新增导出 `ArtifactPreview({ projectId, runId, kind, artifactKey }: { projectId: string; runId: string; kind: ArtifactRenderKind; artifactKey: string })`。

- [ ] **Step 1: Write the failing test**

`run-artifacts.test.tsx`：

```tsx
import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { RunOverviewView } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunArtifactsView } from './RunArtifactsView';

const OVERVIEW: RunOverviewView = {
  execution: null,
  testPoints: { total: 2, covered: 1, notApplicable: 0, uncovered: 1 },
  testCaseCount: 1,
  automationFileCount: 2,
  requirement: null,
  warnings: [],
};

describe('RunArtifactsView', () => {
  it('shows artifact counts, toggles test points/cases, and file cards', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/artifacts', () =>
        HttpResponse.json({
          items: [
            { key: 'test-point-ir.json', file: 'test-point-ir.json', artifactType: 'test_point_ir', size: 2048, modifiedAt: '2026-12-06T01:00:00Z' },
            { key: 'cases/module-01.json', file: 'cases/module-01.json', artifactType: 'test_case_ir', size: 4096, modifiedAt: '2026-12-06T02:00:00Z' },
          ],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/views/test-points', () =>
        HttpResponse.json({ kind: 'test_points', items: [{ id: 'TP-1', title: '测试点一', module: 'M', category: '', status: 'covered', requirementIds: [], ruleIds: [], designMethods: [], coverageDimensions: [], interfaceRefs: [], sourceRefs: [] }] }),
      ),
      http.get('/api/runs/P1/RUN-1/views/test-cases', () =>
        HttpResponse.json({ kind: 'test_cases', items: [{ caseId: 'TC-1', title: '用例一', module: 'M', priority: 'P0', testType: '', designMethod: '', preconditions: [], testData: [], steps: [], expectedResults: [], coverageDimensions: [], interfaceRefs: [], requirementIds: [], testPointIds: [], version: 1, changeStatus: '', status: '' }] }),
      ),
      http.get('/api/runs/P1/RUN-1/tree', () =>
        HttpResponse.json({ kind: 'tree', type: 'test_points', roots: [] }),
      ),
    );
    renderWithProviders(
      <RunArtifactsView projectId="P1" runId="RUN-1" overview={OVERVIEW} />,
    );
    expect(await screen.findByText('运行产物')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '测试点 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '用例 1' })).toBeInTheDocument();
    expect(screen.getByText('test-point-ir.json')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '用例 1' }));
    expect(await screen.findByText('用例一')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix console/web test -- src/features/run/run-artifacts.test.tsx`
Expected: FAIL（组件不存在）。

- [ ] **Step 3: Implement the artifacts view and preview drawer**

- `RunArtifactsView`：
  - 顶部「运行产物」卡片：需求 / 策略 / 测试点 / 用例 / 自动化 / 执行报告的数量。需求与策略从 `getArtifacts` 的 `artifactType` 计数；测试点/用例/自动化取 `overview`；执行报告计数 `execution_report_ir`。
  - 「产物浏览」卡片：分段按钮 `测试点 N` / `用例 N`；选中后用 `TestPointsView` 或 `TestCasesView`（它们已含树、筛选和表格）。
  - 「产物文件」卡片：`getArtifacts` 列表，每张卡显示路径、大小（`KB`）、修改时间；点击设置 `selectedEntry` 打开 `ArtifactPreviewDrawer`。
  - 无产物时 `EmptyState('暂无产物')`。
- `ArtifactsPanel.tsx`：把内部 `ArtifactRenderer` 保留，并导出：
  ```tsx
  export function ArtifactPreview({ projectId, runId, kind, artifactKey }: {
    projectId: string; runId: string; kind: ArtifactRenderKind; artifactKey: string;
  }) {
    return (
      <RawJsonToggle projectId={projectId} runId={runId} artifactKey={artifactKey}>
        <ArtifactRenderer kind={kind} projectId={projectId} runId={runId} />
      </RawJsonToggle>
    );
  }
  ```
- `ArtifactPreviewDrawer`：`Drawer` 标题为文件路径；内容用 `findArtifactKind(entry.artifactType)`，找到时渲染 `ArtifactPreview`，找不到时只渲染 `RawJsonToggle` 包一个提示（或直接显示原始 JSON 读取结果）。关闭按钮/Tab/Escape 沿用 `Drawer`。
- 文件卡片使用 `min-w-0`、`break-all`、`font-mono`，避免长路径撑破。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix console/web test -- src/features/run/run-artifacts.test.tsx`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunArtifactsView.tsx console/web/src/features/run/run-artifacts.test.tsx console/web/src/features/artifacts/ArtifactPreviewDrawer.tsx console/web/src/features/artifacts/ArtifactsPanel.tsx
git commit -m "feat(console-web): add run artifacts overview and preview" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: 评审视图对齐（对象切换 + 树形过滤）

**Files:**
- Modify: `console/web/src/features/run/RunReviewView.tsx`
- Modify: `console/web/src/features/run/ReviewItems.tsx`
- Test: `console/web/src/features/run/reviews.test.tsx`

**Interfaces:**
- Consumes: `getReviews`、`getTestPoints`、`getTestCases`、`TreeView`、`collectLeafIds`。
- Produces:
  - `RunReviewView` 顶部增加评审对象切换：至少包含 `测试点` / `用例`；若运行里还有 `需求` / `策略` 评审，则一并作为可选项，避免隐藏真实 HITL 阶段。切换后展示该阶段最新/活跃评审。
  - `ReviewItems({ items, marks, disabled, onOpen, visibleIds })`，`visibleIds?: Set<string>` 时只渲染其中条目。

- [ ] **Step 1: Write the failing test**

在 `reviews.test.tsx` 增加：

```tsx
it('switches review object between test points and cases', async () => {
  server.use(
    http.get('/api/runs/P1/RUN-1/reviews', () =>
      HttpResponse.json({
        items: [
          { review_id: 'REV-TP', run_id: 'RUN-1', project_id: 'P1', dag: 'first-design', stage: 'test_points', phase: 'A5', round: 1, previous_review_id: null, status: 'open', targets: [], item_hashes: {}, marks: [], changed_items: [], created_at: '2026-12-06T01:00:00Z', created_by: 'x', submitted_at: null, submitted_by: null, approved_at: null, approved_by: null, cancelled_at: null, cancel_reason: null, stale: false, active: true },
          { review_id: 'REV-TC', run_id: 'RUN-1', project_id: 'P1', dag: 'first-design', stage: 'cases', phase: 'A8', round: 1, previous_review_id: null, status: 'open', targets: [], item_hashes: {}, marks: [], changed_items: [], created_at: '2026-12-06T02:00:00Z', created_by: 'x', submitted_at: null, submitted_by: null, approved_at: null, approved_by: null, cancelled_at: null, cancel_reason: null, stale: false, active: true },
        ],
        errors: [],
      }),
    ),
    // 复用现有测试里的 test-points / test-cases / review detail handlers
  );
  renderReview();
  expect(await screen.findByRole('button', { name: /测试点/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /用例/ }));
  expect(await screen.findByText(/评审 · 用例/)).toBeInTheDocument();
});
```

（实现时复用 `reviews.test.tsx` 已有的 fixture 辅助函数；不要复制一整套新 fixture。）

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix console/web test -- src/features/run/reviews.test.tsx`
Expected: FAIL（没有分段切换）。

- [ ] **Step 3: Implement the switch and tree filter**

- `RunReviewView`：
  - 新增 `const [chosenStage, setChosenStage] = useState<HitlStage | null>(null)`；实际 `stage = chosenStage ?? firstActiveStage(reviews) ?? 'cases'`。这样评审列表加载完成后会自动落到第一个活跃阶段，但用户点选后不被覆盖。
  - 可选阶段 = 评审列表里出现过的 stage，按 `requirement / strategy / test_points / cases` 排序；至少渲染 `测试点` / `用例` 两个按钮，标签带该阶段评审条数。只有一个活跃条目阶段时，外观与原型的两段切换一致。
  - `candidate` 只从 `reviews.filter(item => item.stage === stage)` 中选；没有时渲染 `EmptyState('该阶段暂无评审')`，但保留切换按钮。
  - 树：仅当 `stage` 为 `test_points` / `cases` 时用 `<TreeView projectId runId type={stage} selectedId={selectedNodeId} onSelect={...} />`；选中节点时用 `collectLeafIds` 得到 `visibleIds`，传给 `ReviewItems`。`requirement` / `strategy` 继续使用 `ReviewArtifactPanel`。
  - 现有提交、标记、历史轮次、HITL 抽屉逻辑保持不变。
- `ReviewItems`：增加可选 `visibleIds`；过滤时先按 `visibleIds.has(item.id)`。
- 保持无标记视为合格、提交只返工被标记条目的行为。

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix console/web test -- src/features/run/reviews.test.tsx`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunReviewView.tsx console/web/src/features/run/ReviewItems.tsx console/web/src/features/run/reviews.test.tsx
git commit -m "feat(console-web): align run review with prototype" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: 清理代理看板、更新文档、全量验证

**Files:**
- Delete: `console/web/src/features/run/RunStageView.tsx`、`CurrentPhaseCard.tsx`、`GateStrip.tsx`、`RunAgentsView.tsx`、`AgentsBoard.tsx`、`AgentDrawer.tsx`、`stage.test.tsx`、`agents.test.tsx`
- Modify: `console/README.md`

**Interfaces:**
- Consumes: 前 8 个任务。
- Produces: 无死代码；README 记录新接口。

- [ ] **Step 1: Delete the old views and tests**

先确认没有残留引用：

```bash
grep -rn "RunStageView\|CurrentPhaseCard\|GateStrip\|RunAgentsView\|AgentsBoard\|AgentDrawer" console/web/src --include=*.ts --include=*.tsx
```

Expected: 只命中被删除文件自身。若有其他引用，先改到新组件。

删除文件：

```bash
git rm console/web/src/features/run/RunStageView.tsx \
  console/web/src/features/run/CurrentPhaseCard.tsx \
  console/web/src/features/run/GateStrip.tsx \
  console/web/src/features/run/RunAgentsView.tsx \
  console/web/src/features/run/AgentsBoard.tsx \
  console/web/src/features/run/AgentDrawer.tsx \
  console/web/src/features/run/stage.test.tsx \
  console/web/src/features/run/agents.test.tsx
```

- [ ] **Step 2: Update console/README.md**

在接口列表中加入：

```md
- `GET /api/runs/:projectId/:runId/gates`：读取 `gates/<GATE>.json` 与 `coverage-obligation-ir.json`，返回逐道门禁、阻塞/提醒和覆盖义务。
- `GET /api/runs/:projectId/:runId/overview`：汇总执行报告、测试点/用例计数、自动化文件数与显式运行 ↔ 需求关联。
```

并注明运行详情视图为「概览 / 评审 / 产物 / 门禁 / 日志」，不展示代理看板。

- [ ] **Step 3: Run the full verification**

```bash
npm --prefix console run typecheck
cd console && node --import tsx --test test/run-gates.test.ts test/run-overview.test.ts test/workbench.test.ts
npm --prefix console/web test -- src/features/run
npm --prefix console/web run build
```

Expected: 全部 PASS；`build` 无 TypeScript 错误。

- [ ] **Step 4: Run the whole backend and frontend suites**

```bash
npm --prefix console test
npm --prefix console/web test
```

Expected: 全部 PASS。若旧测试因标签改名或代理看板删除而失败，更新断言到新交互，不删除覆盖点。

- [ ] **Step 5: Commit**

```bash
git add -A console/web/src/features/run console/README.md
git commit -m "chore(console): remove run agent board and document run detail" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Self-Review

- **Spec coverage**：§5.3 的头部操作、阶段条、五个标签、概览四卡、产物三段式、门禁汇总/逐项/G3 义务、评审对象切换与树、日志现有事件流都有对应任务。代理看板按规格移除。
- **已知限制**：`打开需求` 只认显式入库字段；当前没有入库记录时会隐藏。这是规格 §5.4「不按项目或目录名猜测」的直接结果，不伪造关联。`打开运行目录` 浏览器无法直接打开本地目录，改由「复制继续命令」携带 run 目录。
- **类型一致性**：后端 `GateView` / `RunOverview` 与前端 `*View` 字段一一对应；snake_case → camelCase 的映射集中在 `endpoints.ts`。
- **Review Focus 对应测试**：缺失/损坏门禁（Task 1）、缺失产物空态（Task 2/5）、不猜测需求（Task 2）、长内容布局（Task 6/7 的 `min-w-0`/`break-all`/容器滚动）、旧深链重定向（Task 4）。
