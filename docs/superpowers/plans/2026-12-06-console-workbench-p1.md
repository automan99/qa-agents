# 灵测平台控制台重构 P1：工作台与运行信号实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把控制台默认首页切到「工作台」，并让工作台与运行列表都显示跨运行的待办信号（待评审 / 待决策 / 失败门禁）与项目分组。

**Architecture:** 工具面新增只读 `run-status-batch` 信号索引命令，一次进程扫描 `.atd/projects/*/runs/*`，复用 `buildRunStatus` 后输出紧凑信号；控制台服务端缓存 5–10 秒，`listRuns` 合并信号，`workbenchView` 聚合收件箱、进行中、最近完成与仓库健康。前端新增 `features/workbench`，运行列表改为宽表格 + 项目分组 + 筛选。

**Tech Stack:** Node.js 20+、TypeScript、Fastify 5、`node:test`、React 19、React Router 7、TanStack Query 5、Vite 7、Vitest 3、MSW 2、Tailwind 4。

**Spec:** `docs/superpowers/specs/2026-12-05-console-product-workspace-design.md`（§5.1 工作台、§5.2 运行列表、§6.2 收件箱聚合、§9 P1、§10 验收 2/3）
**Prototype:** `docs/superpowers/prototypes/shots/01-workbench.png`、`11-runs.png`

**Scope:** 只做 spec 的 P1。P0 已完成：`pluginRoot`/`productRoot` 拆分、产品扫描层、产品页与需求详情。P2（运行详情关联 / 全局搜索）、P3（入库）不在本计划。

## Global Constraints

- 运行状态、评审、决策、门禁的真相来源是 ATD 工具面；控制台只展示，不重算。
- P1 的批量查询必须走**工具面只读批量命令**；禁止服务端逐运行 spawn `run-status`。
- 收件箱聚合在服务端缓存 5–10 秒；缓存键至少包含 `.atd` 根。
- `run-status-batch` 只读：不写 `run.json`、`gates/`、`reviews/`、`decisions/`。
- 工作台默认路由 `/workbench`；`/` 重定向到工作台。
- 运行列表与工作台全宽；状态不只靠颜色；所有行可深链。
- 不提供「在控制台新建运行」按钮；运行由对话中的技能启动。
- 不新增前端运行时依赖。
- 测试命令：
  - `npm run test:atd`
  - `npm --prefix console test`
  - `npm --prefix console/web test`
  - `npm --prefix console run typecheck`
  - `npm --prefix console/web run build`
  - `npm run typecheck`

## Review Focus

1. **批量索引失败 / 根不存在 / 单运行损坏**：`run-status-batch` 返回 `items` + `errors`，控制台显示信号未知，不 500；单个坏 `run.json` 不拖垮其他运行。
2. **待办合并口径**：待评审 = `pending_reviews`；待决策 = `decisions.status === 'open'`；失败门禁 = `gates` 中 `fail/failed/blocked`。不要混入已回答决策或通过门禁。
3. **规模**：5000 个运行时不得逐运行 spawn；批量命令一次扫描，服务端缓存；工作台首屏不被全量详情拖慢。
4. **排序与深链**：收件箱按阻塞交付 > 阻塞当前阶段 > 一般提醒，再按最近更新；评审深链到 `/runs/<p>/<r>/review`，决策/门禁深链到 `/runs/<p>/<r>/stage`。
5. **筛选与分组**：运行列表默认按项目分组，切平铺后列不丢；搜索/项目/状态/DAG/阶段/只看待办组合后仍能深链。

---

## Task 0: 基线

- [ ] 运行现有测试并记录基线

```bash
npm run test:atd
npm --prefix console test
npm --prefix console/web test
```

Expected: 记录当前失败项；后续任务只对自己引入的失败负责。

---

## Task 1: 工具面 `run-status-batch` 信号索引

**Files:**
- Modify: `tools/atd/status.ts`
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_run_status_batch.test.ts`

**Interfaces:**
- Consumes: `buildRunStatus(runDir)`、`initRun`、`updatePhase`、`recordGate`、`askDecision`（测试）。
- Produces:
  - `export interface RunSignalReview { review_id: string; stage: string; phase: string; round: number; status: string; mark_count: number }`
  - `export interface RunSignalDecision { decision_id: string; phase: string; kind: string; question: string; blocking: boolean }`
  - `export interface RunSignalGate { gate: string; status: string }`
  - `export interface RunSignalSummary { run_dir: string; run_id: string; project_id: string; dag: string; state: string; current_phase: string | null; active_phases: string[]; phases: Record<string, unknown>; gates: Record<string, unknown>; progress: { total_modules: number; finished_modules: number; running_modules: string[] }; last_event_at: string | null; pending_reviews: RunSignalReview[]; open_decisions: RunSignalDecision[]; failed_gates: RunSignalGate[] }`
  - `export interface RunSignalBatch { items: RunSignalSummary[]; errors: string[] }`
  - `export function buildRunSignals(root: string): RunSignalBatch`
  - CLI: `run-status-batch --root <root> --json`。

- [ ] **Step 1: 写失败测试**

`tools/atd/tests/test_run_status_batch.test.ts`：

```ts
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { askDecision } from '../decisions.js';
import { initRun } from '../init_run.js';
import { recordGate, updatePhase } from '../run_state.js';
import { buildRunSignals } from '../status.js';
import { tempDir } from './helpers.js';

async function makeRun(root: string, project: string, runId: string): Promise<string> {
  const doc = join(root, `${project}-${runId}.md`);
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(root, '.atd'), project, runId, [doc]);
}

test('batch signals aggregate reviews, decisions, and failed gates', async (t) => {
  const dir = await tempDir(t);
  const a = await makeRun(dir.path, 'P1', 'RUN-1');
  updatePhase(a, 'A5', 'running');
  recordGate(a, 'G3', 'fail');
  askDecision(a, {
    id: 'D-1', phase: 'A5', kind: 'clarify',
    question: '退款时限？', options: [{ id: 'yes', label: '是' }], blocking: true,
  });
  const b = await makeRun(dir.path, 'P2', 'RUN-2');
  updatePhase(b, 'A1', 'passed');

  const batch = buildRunSignals(join(dir.path, '.atd'));
  assert.deepEqual(batch.errors, []);
  assert.equal(batch.items.length, 2);
  const one = batch.items.find((item) => item.run_id === 'RUN-1');
  assert.equal(one?.failed_gates[0].gate, 'G3');
  assert.equal(one?.failed_gates[0].status, 'fail');
  assert.equal(one?.open_decisions[0].decision_id, 'D-1');
  assert.equal(one?.current_phase, 'A5');
});

test('missing root and malformed run.json degrade without throwing', async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(buildRunSignals(join(dir.path, 'missing')), {
    items: [],
    errors: [],
  });
  const bad = join(dir.path, '.atd', 'projects', 'P1', 'runs', 'BAD');
  mkdirSync(bad, { recursive: true });
  writeFileSync(join(bad, 'run.json'), '{bad', 'utf8');
  const batch = buildRunSignals(join(dir.path, '.atd'));
  assert.deepEqual(batch.items, []);
  assert.ok(batch.errors.length > 0);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_run_status_batch.test.ts`
Expected: FAIL，`buildRunSignals` 不存在。

- [ ] **Step 3: 实现 `buildRunSignals` 与 CLI**

`status.ts`：

- 复用 `buildRunStatus`，把完整状态压缩为信号：
  - `pending_reviews` 从 `status.pending_reviews` 映射 `{review_id, stage, phase, round, status, mark_count}`（`mark_count = review.marks?.length ?? 0`）。
  - `open_decisions` 从 `status.decisions.filter(d => d.status === 'open')` 映射 `{decision_id, phase, kind, question, blocking}`。
  - `failed_gates` 从 `Object.entries(status.gates)` 中状态为 `fail/failed/blocked` 的项。
  - 其余字段从 status 原样复制（`phases`/`gates`/`progress`/`last_event_at`）。
- 扫描 `<root>/projects/*/runs/*`：只处理存在 `run.json` 的目录；`buildRunStatus` 抛错时 `errors.push(`${runDir}: ${message}`)` 并继续。
- 按 `last_event_at` 降序、再按 `run_id` 排序；缺失 root → `{items: [], errors: []}`。

`cli.ts`：

```ts
function _cmd_run_status_batch(args: Args): number {
  const result = buildRunSignals(String(args.root));
  if (args.json) console.log(pyJsonDumps(result, { indent: 2 }));
  else console.log(`${result.items.length} runs, ${result.errors.length} errors`);
  return 0;
}
```

注册：

```ts
{
  name: 'run-status-batch',
  help: '批量输出运行信号索引（只读）',
  run: _cmd_run_status_batch,
  options: [opt('root', { required: true }), opt('json', { kind: 'flag' })],
},
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_run_status_batch.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/status.ts tools/atd/cli.ts tools/atd/tests/test_run_status_batch.test.ts
git commit -m "feat(atd): add read-only run signal batch command"
```

---

## Task 2: 控制台批量调用、缓存与运行信号

**Files:**
- Modify: `console/src/toolPlane.ts`
- Create: `console/src/runSignals.ts`
- Modify: `console/src/runStore.ts`
- Test: `console/test/run-signals.test.ts`
- Test: `console/test/runs.test.ts`

**Interfaces:**
- Consumes: CLI `run-status-batch`；`RunStatus` 的 snake_case 字段。
- Produces:
  - `toolPlane.ts`: `export interface RunSignalSummary`（与工具面 snake_case 一致）、`export interface RunSignalBatch { items: RunSignalSummary[]; errors: string[] }`、`export async function runSignals(config): Promise<RunSignalBatch>`。
  - `runSignals.ts`:
    - `export type TodoTone = 'normal' | 'warning' | 'danger'`
    - `export interface RunSignals { pendingReviews: number; openDecisions: number; failedGates: number; todoCount: number; tone: TodoTone; breakdown: { reviews: number; decisions: number; gates: number } }`
    - `export function signalsFor(summary: RunSignalSummary): RunSignals`
    - `export async function loadRunSignals(config): Promise<{ map: Map<string, RunSignalSummary>; warnings: string[] }>`
    - `export function clearRunSignalCache(): void`
  - `runStore.ts`:
    - `RunListItem` 增加 `lastEventAt: string | null`、`signals: RunSignals | null`。
    - `listRuns(config)` 合并 `loadRunSignals`；没有信号的运行 `signals: null`。

- [ ] **Step 1: 写失败测试**

`console/test/run-signals.test.ts`：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { clearRunSignalCache, loadRunSignals, signalsFor } from '../src/runSignals.js';
import { listRuns } from '../src/runStore.js';
import { TOKEN } from './helpers.js';

async function run(root: string, project: string, runId: string, state = 'running'): Promise<void> {
  const dir = join(root, 'projects', project, 'runs', runId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'run.json'), JSON.stringify({
    run_id: runId, project_id: project, dag: 'first-design', state,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z',
    phases: { A5: { status: 'running' } }, gates: { G3: 'fail' },
  }));
  await mkdir(join(dir, 'decisions'), { recursive: true });
  await writeFile(join(dir, 'decisions', 'D-1.json'), JSON.stringify({
    schema_version: '1.0', decision_id: 'D-1', run_id: runId, project_id: project,
    phase: 'A5', agent: null, kind: 'clarify', question: '退款时限？', context: null,
    options: [], allow_custom: false, blocking: true, dedupe_key: null, source_refs: [],
    status: 'open', answer: null, answered_via: null, answered_by: null,
    created_at: '2026-12-02T00:00:00Z', answered_at: null, expires_at: null, consumed_at: null,
  }));
}

test('signals merge decisions and gates, and listRuns exposes them', async () => {
  clearRunSignalCache();
  const root = await mkdtemp(join(tmpdir(), 'atd-console-signals-'));
  await run(root, 'P1', 'RUN-1');
  await run(root, 'P1', 'RUN-2', 'passed');
  const config = loadConfig({ root, token: TOKEN });
  const loaded = await loadRunSignals(config);
  const one = loaded.map.get('P1/RUN-1');
  assert.equal(one?.open_decisions.length, 1);
  assert.equal(one?.failed_gates[0].gate, 'G3');
  const items = await listRuns(config);
  const listOne = items.find((item) => item.runId === 'RUN-1');
  assert.equal(listOne?.signals?.openDecisions, 1);
  assert.equal(listOne?.signals?.failedGates, 1);
  assert.equal(listOne?.signals?.todoCount, 2);
  assert.equal(listOne?.signals?.tone, 'danger');
});
```

更新 `console/test/runs.test.ts`：现有 fixture 的 `RunListItem` 断言不变；增加一条断言 `list.json().items[0].signals` 为对象或 `null`（批量命令无 gate/decision 时 `todoCount=0`）。

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
node --import tsx --test console/test/run-signals.test.ts
node --import tsx --test console/test/runs.test.ts
```

Expected: FAIL，模块/函数不存在。

- [ ] **Step 3: 实现批量调用、缓存与合并**

`toolPlane.ts`：

```ts
export async function runSignals(config: ConsoleConfig): Promise<RunSignalBatch> {
  const cli = cliInvocation(config);
  const { stdout } = await execFileAsync(
    cli.command,
    [...cli.prefix, 'run-status-batch', '--root', config.root, '--json'],
    { timeout: 30_000 },
  );
  return JSON.parse(stdout) as RunSignalBatch;
}
```

`runSignals.ts`：

- 模块级 `Map<string, { at: number; data: RunSignalBatch }>`，TTL 7_000ms；键 `config.root`。
- `loadRunSignals`：缓存命中直接返回；否则调用 `runSignals(config)`；失败时返回 `{ map: new Map(), warnings: [message] }`（不抛 500），并把空结果缓存 2 秒，避免连续重试。
- `signalsFor`：
  - `pendingReviews = summary.pending_reviews.length`；
  - `openDecisions = summary.open_decisions.length`；
  - `failedGates = summary.failed_gates.length`；
  - `todoCount = 三者和`；
  - `tone = failedGates > 0 || summary.state in ['failed','blocked'] ? 'danger' : todoCount > 0 ? 'warning' : 'normal'`。
- `clearRunSignalCache()` 清空 Map（测试用）。

`runStore.ts`：

- `listRuns` 读取 run.json 后调用 `loadRunSignals(config)`，按 `${projectId}/${runId}` 合并：
  - `signals = summary ? signalsFor(summary) : null`；
  - `lastEventAt = summary?.last_event_at ?? updatedAt`。
- 批量失败时所有 `signals: null`，列表仍返回。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
node --import tsx --test console/test/run-signals.test.ts
node --import tsx --test console/test/runs.test.ts
npm --prefix console run typecheck
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src console/test/run-signals.test.ts console/test/runs.test.ts
git commit -m "feat(console): batch run signals with cache and list merge"
```

---

## Task 3: 工作台聚合与路由

**Files:**
- Create: `console/src/workbench.ts`
- Create: `console/src/routes/workbench.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/workbench.test.ts`
- Test: `console/test/workbench-routes.test.ts`

**Interfaces:**
- Consumes: `loadRunSignals`、`signalsFor`、`productOverview`（P0）。
- Produces:
  - `export type InboxKind = 'review' | 'decision' | 'gate'`
  - `export interface InboxItem { id: string; kind: InboxKind; projectId: string; runId: string; dag: string; phase: string | null; count: number; reason: string; href: string; tone: 'danger' | 'warning' | 'accent'; updatedAt: string }`
  - `export interface RunningRun { projectId: string; runId: string; dag: string; state: string; currentPhase: string | null; progress: { totalModules: number; finishedModules: number; runningModules: string[] }; lastEventAt: string | null }`
  - `export interface CompletedRun { projectId: string; runId: string; dag: string; state: string; completedAt: string }`
  - `export interface HealthItem { id: string; kind: 'missing_design' | 'unlinked_scripts' | 'uncommitted'; label: string; count: number; href: string }`
  - `export interface WorkbenchView { inbox: InboxItem[]; running: RunningRun[]; completed: CompletedRun[]; health: { items: HealthItem[]; warnings: string[] }; counts: { pending: number; running: number; completed: number; uncommitted: number }; generatedAt: string; warnings: string[] }`
  - `export async function workbenchView(config): Promise<WorkbenchView>`
  - `export function clearWorkbenchCache(): void`
  - Route `GET /api/workbench`.

- [ ] **Step 1: 写失败测试**

`console/test/workbench.test.ts` 用临时 `.atd` + 产品目录：

- 先建一个临时 `productRoot`，再 `loadConfig({ root: join(productRoot, '.atd'), productRoot, token: TOKEN })`；运行目录放在 `join(productRoot, '.atd', 'projects', ...)`，产品目录放在 `join(productRoot, 'cases', ...)`。
- 一个运行 `RUN-1`：`state: 'running'`、`G3: 'fail'`、开放决策 `D-1`、一个开放评审（可写 `reviews/REV-1.json`，字段按 `ReviewRecord`；或使用工具面 `openReview`）。
- 一个运行 `RUN-2`：`state: 'passed'`，`phases.A8.finished_at` 设为完成时间。
- 产品根：`cases/交易/订单退款/cases.yaml` + `test_misc.py` + `specs/` 缺失。
- 断言：
  - `inbox` 包含 review、decision、gate 三类；gate 的 tone 为 `danger`；href 正确；
  - `running` 只含 RUN-1；
  - `completed` 含 RUN-2；
  - `health.items` 含缺设计文档与脚本未关联；
  - `counts.pending === inbox.length`。

`console/test/workbench-routes.test.ts`：

- `/api/workbench` 无 token → 401；带 token → 200 且 `inbox` 数组。
- 批量失败（把 `.atd` 指到不可读/缺失）→ 200，`warnings` 非空，`inbox` 为空。

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
node --import tsx --test console/test/workbench.test.ts
node --import tsx --test console/test/workbench-routes.test.ts
```

Expected: FAIL，模块/路由不存在。

- [ ] **Step 3: 实现聚合**

收件箱规则：

- 评审：`pending_reviews.length > 0` → `{kind:'review', count, phase: first.phase, reason: `有 ${count} 个阶段等待人工评审`, href: `/runs/${p}/${r}/review`, tone: 'warning'}`。
- 决策：`open_decisions.length > 0` → `{kind:'decision', count, reason: `有 ${count} 个决策等你回答`, href: `/runs/${p}/${r}/stage`, tone: 'warning'}`。
- 门禁：`failed_gates.length > 0` → `{kind:'gate', count, reason: `${gates.join('、')} 未通过`, href: `/runs/${p}/${r}/stage`, tone: 'danger'}`。
- 若 `state in ['blocked','failed']`，对应 item 的 tone 升级为 `danger`。
- 排序：tone rank danger=0、warning=1、accent=2；同 rank 按 `last_event_at`（无则 `''`）降序，再按 `run_id`。

进行中：

- `state` 为 `running/in_progress/active/pending/awaiting_review/blocked`，或 `active_phases.length > 0` / `current_phase !== null`；排除 `passed/succeeded/completed/done/failed/cancelled`。
- 映射 `progress` 的 snake_case 到 camelCase；按 `last_event_at` 降序。

最近完成：

- `state` 为 `passed/succeeded/completed/done`；`completedAt` = `phases` 中最大的 `finished_at`，否则 `last_event_at`；按时间降序取 8 条。

仓库健康：

- `const overview = await productOverview(config)`；
- 缺设计：`overview.requirements.filter(i => !i.hasDesign).length` → `label: `${n} 个需求缺少设计文档``，href `/product?tab=health`。
- 脚本未关联：`sum(i.unlinkedScriptCount)` → `label: `${n} 个脚本未关联用例``。
- 未提交：`overview.uncommittedCount` → `label: `${n} 个文件未提交``；只加非零项。
- `warnings` 合并 `overview.warnings` 与 `loadRunSignals` 的 warnings。

缓存：`workbenchView` 结果按 `config.root` 缓存 7 秒；`clearWorkbenchCache()`。

路由：`console/src/routes/workbench.ts` 注册 `GET /api/workbench`；`app.ts` 注册。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
node --import tsx --test console/test/workbench.test.ts
node --import tsx --test console/test/workbench-routes.test.ts
npm --prefix console run typecheck
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src console/test/workbench.test.ts console/test/workbench-routes.test.ts
git commit -m "feat(console): aggregate workbench inbox and run health"
```

---

## Task 4: 前端工作台 API 类型与 endpoints

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Test: `console/web/src/api/workbench-api.test.ts`

**Interfaces:**
- Produces：
  - `TodoTone`、`RunSignals`；`RunListItem` 增加 `lastEventAt`、`signals`。
  - `InboxItem`、`RunningRun`、`CompletedRun`、`HealthItem`、`WorkbenchView`。
  - `getWorkbench(): Promise<WorkbenchView>`。

- [ ] **Step 1: 写失败测试**

```ts
it('loads the workbench view', async () => {
  server.use(http.get('/api/workbench', () => HttpResponse.json({
    inbox: [], running: [], completed: [],
    health: { items: [], warnings: [] },
    counts: { pending: 0, running: 0, completed: 0, uncommitted: 0 },
    generatedAt: '2026-12-06T00:00:00Z', warnings: [],
  })));
  const data = await getWorkbench();
  expect(data.counts.pending).toBe(0);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/api/workbench-api.test.ts`
Expected: FAIL，类型/函数不存在。

- [ ] **Step 3: 实现类型与 endpoint**

字段与服务端 camelCase 完全一致；`getWorkbench` 调用 `/api/workbench`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test -- src/api/workbench-api.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/api
git commit -m "feat(console-web): add workbench API types"
```

---

## Task 5: 工作台页面

**Files:**
- Create: `console/web/src/features/workbench/WorkbenchPage.tsx`
- Create: `console/web/src/features/workbench/index.ts`
- Modify: `console/web/src/app/routes.tsx`（先加 `/workbench`）
- Test: `console/web/src/features/workbench/workbench.test.tsx`

**Interfaces:**
- Produces: `export function WorkbenchPage()`.

- [ ] **Step 1: 写失败测试**

使用 `msw` fixture 包含 1 条 review、1 条 decision、1 条 gate、2 个进行中、1 个已完成、2 条健康项。断言：
- 标题「工作台」；
- 统计卡「等你处理」「进行中」「已完成」「未提交文件」；
- 收件箱 3 条，gate 文案含「G3」；
- 进行中显示 `RUN-1`、`3/8` 进度、最近事件；
- 最近完成显示 `RUN-2`；
- 健康项显示「缺少设计文档」；
- 点击 gate 行跳转 `/runs/P1/RUN-1/stage`（用 `MemoryRouter` + `LocationProbe` 断言）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/features/workbench/workbench.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现页面**

- `useQuery(['workbench'], getWorkbench, { staleTime: 5_000 })`。
- `PageHeader` 标题「工作台」，描述：`${pending} 件事在等你，${running} 个运行进行中，${completed} 个已完成。先处理阻塞交付的事项。`
- 操作：「刷新」按钮 `refetch`。
- 统计卡 4 个。
- 布局：`grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]`；左列「等你处理」「进行中」，右列「最近完成」「仓库健康」。
- 收件箱：每行 `Link` 到 `href`；左侧 tone 图标/点；主文案 `reason`；次行 `project / run · phase`；右侧 `Badge` 显示 `count` + 箭头。
- 进行中：run ID、状态 Badge、`project · dag`、当前阶段、进度条（`finished/total`）、最近事件时间；Link 到 `/runs/<p>/<r>`。
- 最近完成：run ID、状态、`project · dag`、完成时间；Link 到 `/runs/<p>/<r>`。
- 仓库健康：每项 `Link` 到 href，显示 label / count。
- 空态：收件箱「当前没有需要你处理的事项」+「查看进行中运行」；进行中/最近完成/健康各自空态。
- `warnings` 非空时显示一条 `role="note"` 警告。
- 错误 `ErrorState` + 重试。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test -- src/features/workbench/workbench.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/features/workbench console/web/src/app/routes.tsx
git commit -m "feat(console-web): add workbench page"
```

---

## Task 6: 运行列表信号、分组与筛选

**Files:**
- Modify: `console/web/src/features/run/RunListPage.tsx`
- Modify: `console/web/src/features/run/run.test.tsx`
- Test: `console/web/src/features/run/run-list-signals.test.tsx`

**Interfaces:**
- Consumes: `RunListItem.signals`、`lastEventAt`。
- Produces: 宽表格、项目分组、筛选与搜索；无「新建运行」按钮。

- [ ] **Step 1: 写失败测试**

`run-list-signals.test.tsx`：
- fixture 两个项目、三个运行；RUN-1 有待办（review 1 + gate 1），RUN-2 无待办，RUN-3 已完成。
- 断言：
  - 默认分组显示「P1 · 2 个运行」/「P2 · 1 个运行」；
  - RUN-1 行显示待办 `2`，`title` 含「评审 1 · 决策 0 · 门禁 1」；
  - 切换平铺后出现「项目」列；
  - 「只看有待办」隐藏 RUN-2/RUN-3；
  - 项目筛选只显示 P1；
  - 搜索 RUN-3 只显示 RUN-3；
  - 空列表不再有「新建运行」按钮。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/features/run/run-list-signals.test.tsx`
Expected: FAIL，新 UI 不存在。

- [ ] **Step 3: 实现运行列表**

- 保留 `PageHeader` 标题「运行列表」；删除「新建运行」按钮与提示状态。
- 自定义宽表格（不使用 `DataTable`，以支持分组行）：
  - 列：运行（ID 链接 + DAG 副行）、[项目（仅平铺）]、状态、当前阶段、待办、最近更新。
  - 分组行：`<tr><td colSpan>` 显示 `${projectId} · ${n} 个运行`。
- 待办列：`signals === null` → Badge「未知」；`todoCount === 0` → 「—」；否则 Badge tone 按 `signals.tone`，`title` 为 `评审 x · 决策 y · 门禁 z`。
- 筛选：
  - 项目 select（全部 + `listProjects` 或从 items 派生）；
  - 状态 select（从 items 派生）；
  - DAG select；
  - 阶段 select；
  - 「只看有待办」Toggle/Checkbox；
  - 搜索 input（runId/projectId）。
- 分组开关按钮：`按项目分组` / `平铺`。
- 空态：保留「暂无运行」与“运行由对话中的技能启动”的说明；不提供假按钮。
- 更新 `run.test.tsx` 的 fixtures：加上 `lastEventAt`、`signals`；空列表断言改为不再有「新建运行」按钮。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
npm --prefix console/web test -- src/features/run/run-list-signals.test.tsx
npm --prefix console/web test -- src/features/run/run.test.tsx
npm --prefix console/web run build
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/features/run
git commit -m "feat(console-web): add run signals, grouping, and filters"
```

---

## Task 7: 导航与默认首页切到工作台

**Files:**
- Modify: `console/web/src/app/Sidebar.tsx`
- Modify: `console/web/src/app/Topbar.tsx`
- Modify: `console/web/src/app/CommandPalette.tsx`
- Modify: `console/web/src/app/routes.tsx`
- Modify: `console/web/src/app/App.test.tsx`
- Modify: `console/web/src/app/routes.test.tsx`

**Interfaces:**
- `/` → `/workbench`；`/workbench` → `WorkbenchPage`。
- 侧栏「工作」组：工作台、运行、产品。
- 命令面板：工作台、运行、产品、Agent、技能、规则、指引、设置。
- 顶栏 `/workbench` → 工作台。

- [ ] **Step 1: 写/更新失败测试**

- `routes.test.tsx`：`/` 落地工作台（mock `/api/workbench`）；侧栏「工作台」链接 active；命令面板含「工作台」。
- `App.test.tsx`：侧栏「工作」组包含「工作台」。
- `routes.test.tsx` 的默认首页断言由「运行列表」改为「工作台」。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/app/routes.test.tsx src/app/App.test.tsx`
Expected: FAIL，默认仍是运行列表、导航没有工作台。

- [ ] **Step 3: 实现导航**

- `Sidebar.tsx`：`工作` 组首项 `{to:'/workbench', label:'工作台', icon: LayoutDashboard}`（lucide）。
- `Topbar.tsx`：`/workbench` → 工作台。
- `CommandPalette.tsx`：首项工作台 `/workbench`。
- `routes.tsx`：`/` → `<Navigate to="/workbench" replace />`；新增 `/workbench` 路由。
- 更新测试 fixture/mock。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
npm --prefix console/web test -- src/app/routes.test.tsx src/app/App.test.tsx
npm --prefix console/web test
npm --prefix console/web run build
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/app
git commit -m "feat(console-web): make workbench the default home"
```

---

## Task 8: 文档与全量验证

**Files:**
- Modify: `console/README.md`
- Modify: `tools/atd/tool_contract.json`（仅当契约测试要求时）
- Modify: `docs/superpowers/specs/2026-12-05-console-product-workspace-design.md`（仅在实现与 spec 有偏差时补「P1 实现说明」）

- [ ] **Step 1: 更新 README**

补充：
- 控制台默认首页是工作台；工作台读取 `/api/workbench`，聚合待评审/待决策/失败门禁。
- 工具面 `run-status-batch --root <root> --json` 是只读信号索引；控制台缓存 5–10 秒。
- 运行列表待办口径：评审 = `pending_reviews`；决策 = `open`；门禁 = `fail/failed/blocked`。
- 不提供控制台新建运行。

- [ ] **Step 2: 全量验证**

```bash
npm run test:atd
npm --prefix console test
npm --prefix console/web test
npm --prefix console run typecheck
npm --prefix console/web run build
npm run typecheck
```

Expected: 全部 PASS。

- [ ] **Step 3: 重启控制台并冒烟**

```bash
npm --prefix console run build
npm --prefix console/web run build
# 停止旧进程后重启（沿用当前 token/port）
node console/dist/main.js --root "$PWD/.atd" --web-root "$PWD/console/web/dist" --port 5174 --token <token>
```

冒烟：
- `/api/workbench` 返回 `inbox/running/completed/health/counts`；
- 打开 `/workbench` 能看到工作台页面；
- 运行列表显示待办列与项目分组。

- [ ] **Step 4: 提交**

```bash
git add console/README.md docs/superpowers
git commit -m "docs(console): document P1 workbench and run signals"
```

---

## 已知 P1 简化

- 工作台使用 5–10 秒缓存 + 手动刷新；不做 SSE 推送。
- 「用例为草稿」依赖入库记录（P3），P1 仓库健康只展示缺设计文档、脚本未关联、未提交改动。
- 运行列表不做虚拟滚动；P1 先保证筛选与分组，P2/P4 再优化超大数据量。
- 工作台不展示代理看板（spec 明确）。
- 运行详情仍用现有阶段/评审/产物/日志标签；P2 再做运行 ↔ 产品关联。

## 自检

- **Spec coverage**：§5.1 工作台四分区、§5.2 运行列表分组/筛选/待办、§6.2 批量索引与大忌（逐运行 spawn）、§10 验收 2/3 均有 task。
- **Step scan**：每个 task 都有失败测试、实现、通过测试、提交。
- **Type consistency**：`RunSignalSummary` 在工具面/控制台使用 snake_case；前端 `RunSignals`/`WorkbenchView` 使用 camelCase；路由字段与 endpoints 一致。
- **Review Focus**：坏数据/缺根（Task 1/2/3）、待办口径（Task 2/3）、规模（Task 1/2）、排序/深链（Task 3/5）、筛选/分组（Task 6）都有 owning test。
- **Proportion**：计划只描述决策、签名与测试，不转写组件实现细节。
