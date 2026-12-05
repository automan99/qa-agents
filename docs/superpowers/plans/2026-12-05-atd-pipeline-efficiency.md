# ATD 首次设计流水线提效 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保持 G1–G5、覆盖台账和评审独立性不变的前提下，把 79 条用例的 A1–A9 首次设计从约 60 分钟降到 20–35 分钟。

**Architecture:** 控制面继续由确定性工具平面和 DAG 门禁负责；LLM 代理只做认知产出。第一阶段去掉“工具节点包 agent”的串行往返，并把评审第一遍与 A6 重叠；第二阶段把 A5/A6 按义务和测试点分片，新增确定性 partition/merge 工具；第三阶段引入信封任务总线、租约队列和 reducer，让 A6 用例 worker 自主认领任务、单任务重试、可回放审计。

**Tech Stack:** Node >= 20、TypeScript、node:test + tsx、esbuild、YAML/JSON Schema、DSH workflow engine、现有 `atd_*` 工具平面。

**Spec:** `docs/superpowers/specs/2026-12-04-atd-dual-host-plugin-design.md`、`docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md`；本计划的 Architecture、Expected Impact 和 Out of Scope 是 2026-12-05 讨论后的决策记录。

## Global Constraints

- Node >= 20；核心工具平面不得 import Python。
- 代理只写 `draft` 产物；只有工具平面可以推进阶段、门禁、覆盖率和生命周期。
- 覆盖率与义务处置只由 `atd_check_coverage` / 台账产生；代理不得自报。
- 评审第一遍只能读 `<run_dir>/review-input/`；不得通过分片 bundle、信封 payload 或 prompt 泄漏设计侧产物。
- 不得臆造阈值、角色、数据或预期结果。
- 向后兼容：没有新分片/信封产物的旧 run 必须按原行为执行；新行为不得改变既有 `A1–A9` / `G1–G5` 语义。
- `max_parallel` 必须真实生效；不得再出现硬编码 4。
- 新增产物必须确定性、可内容哈希、可审计；重复投递不得产生重复义务或用例。
- 文档用中文，机器标识符（字段名、命令名、文件名）保持英文。

## File Structure

| 文件 | 职责 |
|---|---|
| `tools/atd/timing.ts` | 从 `run.json` 与 `module-progress.json` 汇总阶段/模块耗时 |
| `tools/atd/shards.ts` | 义务、测试点的确定性分片函数 |
| `tools/atd/envelope.ts` | 信封类型、校验、JSONL 追加与读取 |
| `tools/atd/task_queue.ts` | 文件队列、CAS 认领、租约、重试/死信 |
| `tools/atd/reducer.ts` | 阶段 reducer：判断分片是否齐备 |
| `tools/atd/merge.ts` | 增加 `merge_test_point_irs` |
| `tools/atd/cli.ts` | 新增 `run-timing`、`partition-*`、`merge-test-points`、队列命令 |
| `packaging/dsh/workflows/design.workflow.js` | A1–A9 编排：去工具节点 agent 化、重叠评审、分片 |
| `packaging/dsh/workflows/worker.workflow.js` | 通用 worker 脚本：一个信封 → 一个 agent |
| `packaging/dsh/lib/dispatch.js` | 本地 worker pool：认领、执行、完成/失败 |
| `packaging/dsh/workflow-tool.js` | 注册 `atd_run_case_workers` |
| `packaging/claude-code/commands/design.md` | Claude Code 路径的分片与评审重叠说明 |
| `schemas/agent-envelope.schema.json` | 信封 schema |

## Review Focus

- **分片部分失败**：任一义务/用例分片失败或超时，reducer 必须让 G3/G4 保持阻塞，不能合并部分结果。
- **重复投递/重复入队**：同一 `task_id` 或 `idempotency_key` 只能产生一个任务和一个产物。
- **并发认领与租约**：两个 worker 不得认领同一任务；租约过期后必须能安全回收。
- **门禁绕过/自报**：partition、merge、worker 只能写草稿或调用工具，不能写 `gates/`、不能推进 phase、不能自报覆盖率。
- **评审独立性**：pass 1 的输入、分片 bundle 和信封 payload 只能包含来源 IR 与净化事实，不能包含测试点、用例、台账或处置提议。

---

## Milestone 0 — 先量再改

### Task 1: 阶段耗时报告 `run-timing`

**Files:**
- Create: `tools/atd/timing.ts`
- Modify: `tools/atd/cli.ts`（命令表 + handler）
- Test: `tools/atd/tests/test_timing.test.ts`

**Interfaces:**
- Consumes: `loadJson(path)` from `common.js`。
- Produces:
  ```ts
  export interface PhaseTiming {
    phase: string;
    status: string;
    started_at: string | null;
    finished_at: string | null;
    duration_ms: number | null;
  }
  export interface ModuleTiming extends PhaseTiming { module: string }
  export interface TimingReport {
    run_id: string;
    dag: string;
    wall_ms: number;
    sum_phase_ms: number;
    overlap_ms: number;
    unattributed_ms: number;
    phases: PhaseTiming[];
    modules: ModuleTiming[];
  }
  export function buildTimingReport(runDir: string): TimingReport;
  ```
- CLI: `run-timing --run-dir <dir> [--json]`。

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { buildTimingReport } from '../timing.js';
import { tempDir } from './helpers.js';

test('summarizes phase and module wall clock', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(join(run, 'run.json'), JSON.stringify({
    run_id: 'RUN-1',
    dag: 'first-design',
    phases: {
      A1: { status: 'passed', started_at: '2026-12-05T10:00:00Z', finished_at: '2026-12-05T10:05:00Z' },
      A2: { status: 'passed', started_at: '2026-12-05T10:05:00Z', finished_at: '2026-12-05T10:06:00Z' },
    },
  }));
  writeFileSync(join(run, 'artifacts', 'module-progress.json'), JSON.stringify({
    modules: {
      auth: { phase: 'A6', status: 'passed', started_at: '2026-12-05T10:06:00Z', finished_at: '2026-12-05T10:09:00Z' },
    },
  }));

  const report = buildTimingReport(run);
  assert.equal(report.run_id, 'RUN-1');
  assert.equal(report.sum_phase_ms, 360_000);
  assert.equal(report.phases[0].duration_ms, 300_000);
  assert.equal(report.modules[0].module, 'auth');
  assert.equal(report.modules[0].duration_ms, 180_000);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_timing.test.ts`
Expected: FAIL，`buildTimingReport` 不存在。

- [ ] **Step 3: 实现 `buildTimingReport`**

`timing.ts` 只做只读解析；缺失或非法时间戳返回 `null`，不抛错。`wall_ms = 最晚 finished_at - 最早 started_at`；`sum_phase_ms` 为各 phase 的 `duration_ms` 之和；`overlap_ms = max(0, sum_phase_ms - wall_ms)`，用来观察并行是否真的发生；`unattributed_ms = max(0, wall_ms - (sum_phase_ms - overlap_ms))`。模块从 `artifacts/module-progress.json` 的 `modules` 读取。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_timing.test.ts`
Expected: PASS。

- [ ] **Step 5: 接 CLI 并测试**

在 `cli.ts` 增加 `_cmd_run_timing` 与命令表项：

```ts
{
  name: 'run-timing',
  help: '汇总运行各阶段与模块的墙钟耗时',
  run: _cmd_run_timing,
  options: [opt('run-dir', { required: true }), opt('json', { kind: 'flag' })],
},
```

在 `test_timing.test.ts` 追加 `runCli(['run-timing', '--run-dir', run, '--json'])`，断言 `status === 0` 且 `JSON.parse(stdout).sum_phase_ms === 360000`。

- [ ] **Step 6: 类型检查并提交**

Run: `npm run typecheck && node --import tsx --test tools/atd/tests/test_timing.test.ts`
```bash
git add tools/atd/timing.ts tools/atd/cli.ts tools/atd/tests/test_timing.test.ts
git commit -m "feat(atd): add run-timing phase and module duration report"
```

---

## Milestone 1 — 去掉串行 agent 往返

### Task 2: DSH 工作流折叠 A4.5/A6 规划并修复 `max_parallel`

**Files:**
- Modify: `packaging/dsh/workflows/design.workflow.js`
- Test: `tools/atd/tests/test_workflow_contract.test.ts`（新建）

**Interfaces:**
- Consumes: `args.max_parallel`；`atd_derive_obligations`、`atd_group_modules`、`atd_update_phase`。
- Produces: A5 返回 `{ gate, status, blockers, modules, max_parallel }`；后续 A6 直接读取 `modules`。

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

const WORKFLOW = () => readFileSync(
  repoPath('packaging', 'dsh', 'workflows', 'design.workflow.js'),
  'utf8',
);

test('A4.5 and A6 planning are folded into A5', () => {
  const text = WORKFLOW();
  assert.ok(!text.includes("phase('A4.5"));
  assert.ok(!text.includes("'A6-plan'"));
  assert.ok(text.includes('atd_derive_obligations'));
  assert.ok(text.includes('atd_group_modules'));
  assert.ok(text.includes('const cap = Math.max(1, Math.min(maxParallel, Number(a5.max_parallel) || maxParallel))'));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts`
Expected: FAIL（仍存在独立 `A4.5` 与 `A6-plan`）。

- [ ] **Step 3: 修改工作流**

删除独立的 `phase('A4.5 ...')` 与 `ask('A4.5', ...)`，以及 `phase('A6 规划')` 与 `ask('A6-plan', ...)`。把 A5 的 prompt 扩展为：

```js
const a5 = requirePass(parseJson(await ask('A5', `${rolePrompt('a5')}
先 atd_update_phase --phase A4.5 --status running --agent tool-plane，
再 atd_derive_obligations --run-dir ${runDir}，
再 atd_update_phase --phase A4.5 --status passed --agent tool-plane。
然后 atd_update_phase --phase A5 --status running --agent test-point-designer，
写出 test-point-ir.json 与 coverage-disposition-ir.json，
依次 atd_validate、atd_check_coverage、atd_check_gate G3。
再 atd_update_phase --phase A6 --status running --agent module-case-designer，
调用 atd_group_modules --run-dir ${runDir}，读取 artifacts/module-plan.json，
把 modules 与 max_parallel: ${maxParallel} 一起返回。
返回 {"gate":"G3","status":"pass|fail","blockers":[],"modules":[],"max_parallel":0}。`)), 'A5')
```

用 `a5.modules` 替换原 `plan.modules`；用上面的 `cap` 表达式替换 `Math.min(maxParallel, Number(plan.max_parallel) || maxParallel)`。若 `modules` 为空，抛错。

- [ ] **Step 4: 运行契约测试与 bundle 语法测试**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS；`design.workflow.js` 仍能通过 `new AsyncFunction` 解析。

- [ ] **Step 5: 提交**

```bash
git add packaging/dsh/workflows/design.workflow.js tools/atd/tests/test_workflow_contract.test.ts
git commit -m "perf(dsh): fold deterministic A4.5/A6 planning into A5 and honor max_parallel"
```

---

### Task 3: 评审第一遍推导与 A6 重叠（台账写入仍串行）

**Files:**
- Modify: `packaging/dsh/workflows/design.workflow.js`
- Test: `tools/atd/tests/test_workflow_contract.test.ts`

**Interfaces:**
- Consumes: `atd_sanitize_review_input`、`atd_review_obligations`、`atd_merge_risk_obligations`。
- Produces: 第一遍在模块用例生成期间完成 `review-obligations.json`；`atd_review_obligations` 与风险合并都在模块完成后的 merge agent 内串行执行。

- [ ] **Step 1: 追加失败测试**

```ts
test('omission hunt derivation starts after A7 and overlaps module case design', () => {
  const text = WORKFLOW();
  const pass1Index = text.indexOf("ask('A8-pass1'");
  const loopIndex = text.indexOf('for (const batch of chunk(modules, cap))');
  const awaitIndex = text.indexOf("await pass1Promise");
  assert.ok(pass1Index > -1 && pass1Index < loopIndex);
  assert.ok(awaitIndex > loopIndex);
  // 第一遍只推导，不写台账；台账合并在 merge agent 内串行执行
  assert.ok(!text.slice(pass1Index, loopIndex).includes('atd_review_obligations'));
  const mergeSection = text.slice(text.indexOf("phase('A6 合并')"));
  assert.ok(mergeSection.includes('atd_merge_risk_obligations'));
  assert.ok(mergeSection.includes('atd_review_obligations'));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改工作流**

A7 prompt 保持只写风险 IR，不提前写台账：

```js
const riskPromise = ask('A7', `${rolePrompt('a7')}
先 atd_update_phase --phase A7 --status running --agent risk-explorer，写出 risk-ir.json，
再 atd_update_phase --phase A7 --status passed。返回 {"status":"pass"}。`)
```

在 module 循环前定义 `sanitizePrompt`（只 sanitize，不合并义务）和：

```js
const pass1Promise = (async () => {
  requirePass(parseJson(await riskPromise), 'A7')
  return await ask('A8-pass1', sanitizePrompt)
})()
```

`sanitizePrompt` 让评审员第一遍只读 `review-input/` 并写 `review-obligations.json`，**不要**调用 `atd_review_obligations`。

module 循环结束后先 `requirePass(parseJson(await pass1Promise), 'A8-pass1')`，再执行合并。合并 prompt 串行执行：

```text
atd_update_phase A6 passed
atd_update_phase A7 passed
atd_update_phase --phase A7.5 --status running --agent tool-plane
atd_merge_risk_obligations --run-dir <run_dir>
atd_update_phase --phase A7.5 --status passed --agent tool-plane
atd_review_obligations --run-dir <run_dir> --input <run_dir>/artifacts/review-obligations.json
atd_merge_cases --run-dir <run_dir>
atd_validate --run-dir <run_dir>
atd_check_coverage --run-dir <run_dir>
atd_build_traceability --run-dir <run_dir>
```

这样第一遍的认知工作与 A6 重叠，但台账写入仍然单线，避免风险合并与评审义务合并互相覆盖。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packaging/dsh/workflows/design.workflow.js tools/atd/tests/test_workflow_contract.test.ts
git commit -m "perf(dsh): overlap omission hunt derivation with module case design"
```

---

### Task 4: 合并 A3 策略与 A4 建模

**Files:**
- Modify: `packaging/dsh/workflows/design.workflow.js`
- Test: `tools/atd/tests/test_workflow_contract.test.ts`

**Interfaces:**
- Consumes: `atd_select_methods`、`atd_check_gate G2`。
- Produces: 单个 `A3-A4` agent 返回 `{gate:"G2", status, blockers}`；A3/A4 两条 phase 记录仍分别写入。

- [ ] **Step 1: 追加失败测试**

```ts
test('A3 strategy and A4 modeling share one agent round trip', () => {
  const text = WORKFLOW();
  assert.ok(!text.includes("phase('A4 测试建模')"));
  assert.ok(!text.includes("ask('A4',"));
  assert.ok(text.includes("ask('A3-A4'"));
  assert.ok(text.includes('atd_select_methods'));
  assert.ok(text.includes('test-model-ir.json'));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改工作流**

删除 A4 的独立 `ask`，把 A3 的 `ask('A3', ...)` 改为 `ask('A3-A4', ...)`，prompt 同时包含：

```js
`${rolePrompt('a3')}\n\n${rolePrompt('a4')}
先 atd_update_phase A3 running，调用 atd_select_methods --run-dir ${runDir}，
写出 strategy-ir.json；atd_validate；atd_check_gate G2。
只有 G2 通过才 atd_update_phase A3 passed、atd_update_phase A4 running，
再写 test-model-ir.json，atd_validate，atd_update_phase A4 passed。
返回 {"gate":"G2","status":"pass|fail","blockers":[]}。`
```

`gates.G2` 取自合并结果。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packaging/dsh/workflows/design.workflow.js tools/atd/tests/test_workflow_contract.test.ts
git commit -m "perf(dsh): combine strategy and modeling into one agent round trip"
```

---

## Milestone 2 — 分片 A5/A6

### Task 5: 确定性分片函数 `shards.ts`

**Files:**
- Create: `tools/atd/shards.ts`
- Test: `tools/atd/tests/test_shards.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces:
  ```ts
  export interface Shard { shard_id: string; ids: string[] }
  export function partitionObligations(
    obligations: Array<Record<string, any>>,
    maxShards: number,
  ): Shard[];
  export function partitionTestPoints(
    points: Array<Record<string, any>>,
    maxShards: number,
    chunkSize: number,
  ): Array<Shard & { module: string; case_id_prefix: string }>;
  export function shardCasePrefix(module: string, shardIndex: number): string;
  ```

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { partitionObligations, partitionTestPoints, shardCasePrefix } from '../shards.js';

test('partitions obligations deterministically and completely', () => {
  const obligations = ['O5', 'O1', 'O3', 'O2', 'O4'].map((id) => ({
    obligation_id: id,
    source_refs: [{ requirement_id: 'REQ-1' }],
  }));
  const first = partitionObligations(obligations, 2);
  const second = partitionObligations(obligations, 2);
  assert.deepEqual(first, second);
  assert.equal(first.length, 2);
  assert.deepEqual(first.flatMap((shard) => shard.ids).sort(), ['O1', 'O2', 'O3', 'O4', 'O5']);
  assert.equal(new Set(first.flatMap((shard) => shard.ids)).size, 5);
});

test('one shard when maxShards is 1 or input is small', () => {
  assert.equal(partitionObligations([{ obligation_id: 'O1' }], 4).length, 1);
  assert.deepEqual(partitionObligations([], 4), []);
});

test('partitions test points by module chunk with unique prefixes', () => {
  const points = Array.from({ length: 25 }, (_, index) => ({
    id: `TP-${index + 1}`,
    module: index < 12 ? 'order' : 'auth',
  }));
  const shards = partitionTestPoints(points, 4, 10);
  assert.equal(shards.flatMap((shard) => shard.ids).length, 25);
  const prefixes = shards.map((shard) => shard.case_id_prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
  assert.equal(shardCasePrefix('order', 1), 'TC-ORDER-01-');
  assert.equal(shardCasePrefix('order', 2), 'TC-ORDER-02-');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_shards.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现分片**

`partitionObligations`：过滤含 `obligation_id` 的对象，按 `source_refs[0].requirement_id ?? target.id ?? ''` 再按 `obligation_id` 稳定排序，`shardCount = max(1, min(maxShards, n))`，轮转分配到 `S1..Sn`。

`partitionTestPoints`：按 `module ?? 'unassigned'` 稳定分组，每组按 `chunkSize` 切片；`shard_id = '<module>-<index+1>'`；`case_id_prefix = shardCasePrefix(module, index+1)`。`maxShards` 用于把 `chunkSize` 放大到 `max(chunkSize, ceil(total/maxShards))`，避免分片数过多。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_shards.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/shards.ts tools/atd/tests/test_shards.test.ts
git commit -m "feat(atd): add deterministic obligation and test-point sharding"
```

---

### Task 6: 分片与合并 CLI（`partition-obligations` / `partition-test-points` / `merge-test-points`）

**Files:**
- Modify: `tools/atd/merge.ts`（增加 `merge_test_point_irs`）
- Modify: `tools/atd/cli.ts`（三个命令 + handler）
- Test: `tools/atd/tests/test_cli_shards.test.ts`

**Interfaces:**
- Consumes: `coverage-obligation-ir.json`、`requirement-ir.json`、`business-rule-ir.json`、`test-point-ir.json` 或 `artifacts/test-points/*.json`。
- Produces:
  - `artifacts/obligation-shards.json`：`{ shards: [{shard_id, ids, slice_path}], shard_count }`
  - `artifacts/slices/obligations-<shard_id>.json`：只含来源事实（obligations + 相关 requirements/rules），不含测试点/用例/台账。
  - `artifacts/test-point-shards.json`：`{ shards: [{shard_id, module, ids, case_id_prefix}], shard_count }`
  - `artifacts/test-point-ir.json`：合并后的规范产物，带 artifact envelope。

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli, tempDir } from './helpers.js';

async function makeRun(t: Parameters<typeof tempDir>[0]): Promise<string> {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(join(run, 'run.json'), JSON.stringify({ run_id: 'RUN-1', project_id: 'P1', task_id: 'RUN-1' }));
  writeFileSync(join(run, 'artifacts', 'coverage-obligation-ir.json'), JSON.stringify({
    artifact_type: 'coverage_obligation_ir',
    obligations: [
      { obligation_id: 'O1', source_refs: [{ requirement_id: 'REQ-1' }] },
      { obligation_id: 'O2', source_refs: [{ requirement_id: 'REQ-1' }] },
      { obligation_id: 'O3', source_refs: [{ requirement_id: 'REQ-2' }] },
    ],
  }));
  writeFileSync(join(run, 'artifacts', 'requirement-ir.json'), JSON.stringify({
    artifact_type: 'requirement_ir',
    requirements: [{ id: 'REQ-1' }, { id: 'REQ-2' }],
  }));
  writeFileSync(join(run, 'artifacts', 'test-point-ir.json'), JSON.stringify({
    artifact_type: 'test_point_ir',
    test_points: Array.from({ length: 25 }, (_, index) => ({
      id: `TP-${index + 1}`,
      module: index < 12 ? 'order' : 'auth',
    })),
  }));
  return run;
}

test('partition-obligations writes complete disjoint shards and source-only slices', async (t) => {
  const run = await makeRun(t);
  const result = await runCli(['partition-obligations', '--run-dir', run, '--max-shards', '2', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.shards.length, 2);
  const ids = plan.shards.flatMap((shard: any) => shard.ids).sort();
  assert.deepEqual(ids, ['O1', 'O2', 'O3']);
  const slice = JSON.parse(readFileSync(plan.shards[0].slice_path, 'utf8'));
  assert.ok(slice.obligations.length > 0);
  assert.ok(!('test_cases' in slice));
  assert.ok(!('test_points' in slice));
});

test('partition-test-points writes chunks with unique case prefixes', async (t) => {
  const run = await makeRun(t);
  const result = await runCli([
    'partition-test-points', '--run-dir', run, '--max-shards', '4', '--chunk-size', '10', '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.shards.flatMap((shard: any) => shard.ids).length, 25);
  const prefixes = plan.shards.map((shard: any) => shard.case_id_prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_cli_shards.test.ts`
Expected: FAIL，命令不存在。

- [ ] **Step 3: 实现 `partition-obligations`**

读取台账、`requirement-ir.json`、`business-rule-ir.json`；用 `partitionObligations` 生成 shards；每个 shard 写 `artifacts/slices/obligations-<shard_id>.json`，内容为 `{ shard_id, obligation_ids, obligations, requirements, business_rules }`，只按 obligation 的 `source_refs` 关联 requirement/rule。写 `artifacts/obligation-shards.json`。不得写 `gates/`、不得调用 `recordGate`。

- [ ] **Step 4: 实现 `partition-test-points`**

读取 `artifacts/test-point-ir.json` 的 `test_points`，用 `partitionTestPoints(points, maxShards, chunkSize)` 生成 chunks；写 `artifacts/test-point-shards.json`（`{shards:[{shard_id, module, ids, case_id_prefix}], shard_count}`）。该命令只读产物，不写 `gates/`、不调用 `recordGate`。

- [ ] **Step 5: 实现 `merge_test_point_irs` 与 `merge-test-points`**

在 `merge.ts` 增加与 `merge_case_irs` 同构的 `merge_test_point_irs`（按 `id` 去重，重复报错，缺失 `id` 报错）。CLI 读取 `artifacts/test-points/*.json`（或 `--input` 指定文件），逐份用 `validateArtifact(..., 'test_point_ir')` 校验，合并后写 `artifacts/test-point-ir.json`，外层字段与 `_cmd_merge_cases` 一致（`artifact_id: 'TP-IR-MERGED'`、`artifact_type: 'test_point_ir'`、`created_by: 'atd-tool-plane'`、`sealArtifact`）。

- [ ] **Step 6: 补测并运行**

追加测试：重复 `id` 返回 1；分片操作后 `run.json.gates` 不变。Run: `node --import tsx --test tools/atd/tests/test_cli_shards.test.ts tools/atd/tests/test_merge.test.ts`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add tools/atd/merge.ts tools/atd/cli.ts tools/atd/tests/test_cli_shards.test.ts
git commit -m "feat(atd): add obligation and test-point sharding plus merge commands"
```

---

### Task 7: DSH A5 按义务分片

**Files:**
- Modify: `packaging/dsh/workflows/design.workflow.js`
- Test: `tools/atd/tests/test_workflow_contract.test.ts`

**Interfaces:**
- Consumes: `atd_partition_obligations`、`atd_merge_test_points`、`atd_check_coverage`、`atd_check_gate G3`。
- Produces: A5 分片 agent 写 `artifacts/test-points/<shard_id>.json`；A5 merge agent 写规范 `test-point-ir.json`。

- [ ] **Step 1: 追加失败测试**

```ts
test('A5 is sharded and merged deterministically', () => {
  const text = WORKFLOW();
  assert.ok(text.includes('atd_partition_obligations'));
  assert.ok(text.includes('atd_merge_test_points'));
  assert.ok(text.includes('artifacts/test-points/'));
  assert.ok(text.includes("ask('A5-plan'"));
  assert.ok(text.includes("ask('A5-merge'"));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts`
Expected: FAIL。

- [ ] **Step 3: 改写 A5 编排**

把 Task 2 中单一的 `ask('A5', ...)` 替换成三段：`A5-plan`、并行 shards、`A5-merge`。

- `A5-plan` agent：`atd_update_phase A4.5 running` → `atd_derive_obligations` → `atd_update_phase A4.5 passed` → `atd_update_phase A5 running` → `atd_partition_obligations --run-dir ${runDir} --max-shards ${maxParallel}` → 读取 `artifacts/obligation-shards.json`，返回 `{shards:[{shard_id, ids, slice_path}]}`。
- `parallel(shards.map(shard => () => ask('A5:'+shard.shard_id, shardPrompt)))`；shard prompt 只读 `slice_path`，写 `artifacts/test-points/${shard_id}.json`，测试点 ID 前缀 `TP-${shard_id}-`，不得读其他分片。
- `A5-merge` agent：`atd_merge_test_points --run-dir ${runDir}` → `atd_update_phase A5 passed` → `atd_validate` → `atd_check_coverage` → `atd_check_gate G3` → `atd_update_phase A6 running` → `atd_group_modules`，返回 `{gate, modules, max_parallel}`。
- 若任一 shard 失败，`requirePass` 抛错，不执行 merge/G3。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packaging/dsh/workflows/design.workflow.js tools/atd/tests/test_workflow_contract.test.ts
git commit -m "perf(dsh): shard A5 test-point design by coverage obligation"
```

---

### Task 8: DSH A6 按测试点块分片

**Files:**
- Modify: `packaging/dsh/workflows/design.workflow.js`
- Test: `tools/atd/tests/test_workflow_contract.test.ts`

**Interfaces:**
- Consumes: `atd_partition_test_points`、`atd_merge_cases`。
- Produces: 用例分片写 `artifacts/cases/<module>-<shard>.json`；`merge-cases` 读取整个目录。

- [ ] **Step 1: 追加失败测试**

```ts
test('A6 fans out by test-point chunks with unique case prefixes', () => {
  const text = WORKFLOW();
  assert.ok(text.includes('atd_partition_test_points'));
  assert.ok(text.includes('artifacts/cases/'));
  assert.ok(text.includes('case_id_prefix'));
  assert.ok(!text.includes("ask('A6-plan'"));
  assert.ok(text.includes('chunks'));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts`
Expected: FAIL。

- [ ] **Step 3: 改写 A6 编排**

在 A5-merge 中追加 `atd_partition_test_points --run-dir ${runDir} --max-shards ${maxParallel} --chunk-size 12`，读取 `artifacts/test-point-shards.json`，并把 `chunks:[{shard_id, module, ids, case_id_prefix}]` 与 `gate`、`modules`、`max_parallel` 一起返回；不要再引入独立的 `A6-plan` agent。把原 module 循环改为对 chunks 分批 `parallel`；chunk prompt 写 `artifacts/cases/${shard_id}.json`，ID 必须以 `case_id_prefix` 开头。合并阶段继续用 `atd_merge_cases`。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_workflow_contract.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packaging/dsh/workflows/design.workflow.js tools/atd/tests/test_workflow_contract.test.ts
git commit -m "perf(dsh): fan out module case design by test-point chunks"
```

---

### Task 9: Claude Code `design.md` 对齐分片与评审重叠

**Files:**
- Modify: `packaging/claude-code/commands/design.md`
- Test: `tools/atd/tests/test_content_assets.test.ts`

**Interfaces:**
- Consumes: 同 Task 6/7/8 的 CLI 命令。
- Produces: Claude Code 路径的 A5/A6 说明与 DSH 语义一致。

- [ ] **Step 1: 追加失败测试**

```ts
test('design command documents sharding and review overlap', () => {
  const text = readFileSync(repoPath('packaging/claude-code/commands/design.md'), 'utf8');
  assert.ok(text.includes('partition-obligations'));
  assert.ok(text.includes('partition-test-points'));
  assert.ok(text.includes('merge-test-points'));
  assert.ok(text.includes('review-input'));
  assert.ok(text.includes('与剩余 A6 批次并行'));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_content_assets.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改命令文档**

- A5 节：先 `derive-obligations`，再 `partition-obligations --max-shards <max_parallel>`；按 shard 启动测试点设计器，最后 `merge-test-points` + `check-coverage` + G3。
- A6+A7 节：`group-modules` 后 `partition-test-points --chunk-size 12`；按 chunk 启动设计器。A7 完成后立即 `sanitize-review-input` 并启动评审第一遍，与剩余 A6 批次并行；第一遍完成后 `review-obligations` 并入台账。
- 把 `plan --max-parallel 4` 改为“使用计划的 `max_parallel`（默认 4，用户可覆盖）”。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_content_assets.test.ts tools/atd/tests/test_workflow_gen.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packaging/claude-code/commands/design.md tools/atd/tests/test_content_assets.test.ts
git commit -m "docs(claude): document sharded A5/A6 and overlapping review pass"
```

---

## Milestone 3（可选）— 受控 worker pool 与信封任务总线

> **不做自主编排。** 这里没有 agent 自己决定阶段、门禁、ID 或覆盖率；worker 只能从确定性队列认领下一个任务，执行完回传结果，合并与门禁仍由工具平面/reducer 执行。M3 的收益约 3~6 分钟，主要价值是单任务重试和吞吐；如果不需要，可以整段跳过，M0–M2 仍交付主要加速。

### Task 10: 信封 schema 与存储

**Files:**
- Create: `schemas/agent-envelope.schema.json`
- Create: `tools/atd/envelope.ts`
- Modify: `tools/atd/validate.ts`（`ARTIFACT_SCHEMAS` 增加 `agent_envelope`）
- Test: `tools/atd/tests/test_envelope.test.ts`

**Interfaces:**
- Consumes: `runLock`、`utcNow`、`sha256Text`、`writeJsonAtomic`。
- Produces:
  ```ts
  export type EnvelopeKind = 'task' | 'result' | 'finding' | 'decision_request' | 'decision_answer' | 'heartbeat' | 'error';
  export interface AgentEnvelope {
    envelope_id: string;
    run_id: string;
    stage: string;
    task_id: string;
    parent_task_id?: string | null;
    kind: EnvelopeKind;
    from_role: string;
    to_topic: string;
    payload_ref?: string | null;
    payload_hash?: string | null;
    schema_id?: string | null;
    correlation_id: string;
    causation_id?: string | null;
    trace_id?: string | null;
    idempotency_key: string;
    attempt: number;
    lease_until?: string | null;
    deadline?: string | null;
    priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    visibility?: string[];
    token_budget?: number | null;
    created_at: string;
    content_hash?: string | null;
    status?: 'pending' | 'claimed' | 'done' | 'failed' | 'dead';
  }
  export function createEnvelope(input: Partial<AgentEnvelope> & Pick<AgentEnvelope, 'run_id' | 'stage' | 'task_id' | 'kind' | 'from_role' | 'to_topic'>): AgentEnvelope;
  export function validateEnvelope(value: unknown): string[];
  export function appendEnvelope(runDir: string, envelope: AgentEnvelope): 'appended' | 'duplicate';
  export function readEnvelopes(runDir: string): AgentEnvelope[];
  ```

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { appendEnvelope, createEnvelope, readEnvelopes, validateEnvelope } from '../envelope.js';
import { repoPath, tempDir } from './helpers.js';

test('creates, validates, appends and deduplicates envelopes', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  const envelope = createEnvelope({
    run_id: 'RUN-1', stage: 'A6', task_id: 'T1', kind: 'task',
    from_role: 'reducer', to_topic: 'case-designer', idempotency_key: 'A6:T1',
  });
  assert.deepEqual(validateEnvelope(envelope), []);
  assert.equal(appendEnvelope(run, envelope), 'appended');
  assert.equal(appendEnvelope(run, envelope), 'duplicate');
  assert.equal(readEnvelopes(run).length, 1);
  assert.ok(readFileSync(repoPath('schemas', 'agent-envelope.schema.json'), 'utf8').includes('envelope_id'));
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_envelope.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 schema 与模块**

Schema 必填：`envelope_id`、`run_id`、`stage`、`task_id`、`kind`、`from_role`、`to_topic`、`correlation_id`、`idempotency_key`、`attempt`、`created_at`；为兼容后续字段，`additionalProperties: true`。`appendEnvelope` 在 `runLock` 内读取 `logs/envelopes.jsonl` 的 `idempotency_key` 集合，已存在返回 `duplicate`，否则追加一行。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_envelope.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add schemas/agent-envelope.schema.json tools/atd/envelope.ts tools/atd/validate.ts tools/atd/tests/test_envelope.test.ts
git commit -m "feat(atd): add agent envelope schema and idempotent store"
```

---

### Task 11: 文件任务队列与阶段 reducer

**Files:**
- Create: `tools/atd/task_queue.ts`
- Create: `tools/atd/reducer.ts`
- Test: `tools/atd/tests/test_task_queue.test.ts`

**Interfaces:**
- Consumes: `AgentEnvelope`、`appendEnvelope`、`runLock`。
- Produces:
  ```ts
  export function enqueueTask(runDir: string, envelope: AgentEnvelope): 'enqueued' | 'duplicate';
  export function claimTask(runDir: string, stage: string, options: { workerId: string; leaseMs: number }): AgentEnvelope | null;
  export function completeTask(runDir: string, stage: string, taskId: string, result: AgentEnvelope): void;
  export function failTask(runDir: string, stage: string, taskId: string, error: string, maxAttempts?: number): 'retry' | 'dead';
  export function listTasks(runDir: string, stage: string): { pending: string[]; claimed: string[]; done: string[]; dead: string[] };
  export interface StageReduction { stage: string; status: 'ready' | 'blocked' | 'failed'; completed: string[]; pending: string[]; claimed: string[]; dead: string[]; missing: string[]; }
  export function reduceStage(runDir: string, stage: string, expectedTaskIds: string[]): StageReduction;
  ```

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { createEnvelope } from '../envelope.js';
import { claimTask, completeTask, enqueueTask, failTask, listTasks } from '../task_queue.js';
import { reduceStage } from '../reducer.js';
import { tempDir } from './helpers.js';

function task(id: string) {
  return createEnvelope({ run_id: 'RUN-1', stage: 'A6', task_id: id, kind: 'task', from_role: 'r', to_topic: 't', idempotency_key: id });
}

test('claims are unique and lease expiry allows reclaim', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  for (const id of ['T1', 'T2', 'T3']) enqueueTask(run, task(id));
  const first = claimTask(run, 'A6', { workerId: 'w1', leaseMs: 60_000 });
  const second = claimTask(run, 'A6', { workerId: 'w2', leaseMs: 60_000 });
  assert.ok(first && second);
  assert.notEqual(first!.task_id, second!.task_id);
  assert.equal(claimTask(run, 'A6', { workerId: 'w3', leaseMs: 60_000 })?.task_id, 'T3');
  assert.equal(claimTask(run, 'A6', { workerId: 'w4', leaseMs: 60_000 }), null);

  enqueueTask(run, task('T4'));
  const leased = claimTask(run, 'A6', { workerId: 'w5', leaseMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const reclaimed = claimTask(run, 'A6', { workerId: 'w6', leaseMs: 60_000 });
  assert.equal(reclaimed?.task_id, 'T4');
  assert.equal(reclaimed?.attempt, leased!.attempt + 1);
});

test('duplicate enqueue is idempotent and dead tasks fail the stage', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  assert.equal(enqueueTask(run, task('T1')), 'enqueued');
  assert.equal(enqueueTask(run, task('T1')), 'duplicate');
  const claimed = claimTask(run, 'A6', { workerId: 'w1', leaseMs: 60_000 });
  assert.ok(claimed);
  assert.equal(failTask(run, 'A6', claimed!.task_id, 'boom', 1), 'dead');
  assert.deepEqual(listTasks(run, 'A6').dead, [claimed!.task_id]);
  assert.equal(reduceStage(run, 'A6', [claimed!.task_id]).status, 'failed');
});

test('all complete means ready', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  enqueueTask(run, task('T1'));
  const claimed = claimTask(run, 'A6', { workerId: 'w1', leaseMs: 60_000 })!;
  completeTask(run, 'A6', claimed.task_id, { ...claimed, kind: 'result', task_id: 'T1-result', idempotency_key: 'T1-result' });
  assert.equal(reduceStage(run, 'A6', ['T1']).status, 'ready');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_task_queue.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现队列**

目录：`<runDir>/queue/<stage>/{pending,claimed,done,dead}/<task_id>.json`；`envelope_id` 只用于审计，不参与队列文件命名，保证 `reduceStage` 的 expected 与文件名一致。

- `enqueueTask`：`openSync(path, 'wx')` 创建 pending 文件；`EEXIST` 返回 `duplicate`；同时 `appendEnvelope` 记录任务信封。
- `claimTask`：在 `runLock` 内先把 `claimed` 中 `lease_until < now` 的文件移回 pending 并递增 `attempt`；然后按文件名排序遍历 pending，`renameSync` 到 claimed；`ENOENT` 继续下一个；成功后写回 `worker_id`、`lease_until`、`attempt`。
- `completeTask`：`renameSync` claimed → done，追加 result 信封。
- `failTask`：`attempt+1 >= maxAttempts` → dead，否则 claimed → pending 并递增 attempt；追加 error 信封。
- `reduceStage`：expected 与四个目录求集合差；`dead` 或 `missing` 非空 → `failed`；`pending`/`claimed` 非空 → `blocked`；否则 `ready`。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_task_queue.test.ts`
Expected: PASS。并发测试必须每个任务恰好被认领一次。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/task_queue.ts tools/atd/reducer.ts tools/atd/tests/test_task_queue.test.ts
git commit -m "feat(atd): add lease-based task queue and stage reducer"
```

---

### Task 12: 队列 CLI 与 `reduce-stage`

**Files:**
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_cli_queue.test.ts`

**Interfaces:**
- Consumes: Task 11 的函数。
- Produces CLI：
  `enqueue-task --run-dir --stage --input <envelope.json>`、
  `claim-task --run-dir --stage --worker <id> --lease-ms <n> --json`、
  `complete-task --run-dir --stage --id <task_id> --result <result.json>`、
  `fail-task --run-dir --stage --id <task_id> --error <text> --max-attempts <n>`、
  `list-tasks --run-dir --stage --json`、
  `reduce-stage --run-dir --stage --expected <id,id> --json`。

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli, tempDir } from './helpers.js';

test('queue CLI round-trip reports blocked then ready', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  const input = join(dir.path, 'task.json');
  writeFileSync(input, JSON.stringify({
    envelope_id: 'E1', run_id: 'RUN-1', stage: 'A6', task_id: 'T1', kind: 'task',
    from_role: 'r', to_topic: 't', correlation_id: 'C1', idempotency_key: 'T1',
    attempt: 0, created_at: '2026-12-05T10:00:00Z',
  }));
  assert.equal((await runCli(['enqueue-task', '--run-dir', run, '--stage', 'A6', '--input', input])).status, 0);
  assert.equal(JSON.parse((await runCli(['reduce-stage', '--run-dir', run, '--stage', 'A6', '--expected', 'T1', '--json'])).stdout).status, 'blocked');
  const claimed = JSON.parse((await runCli(['claim-task', '--run-dir', run, '--stage', 'A6', '--worker', 'w1', '--lease-ms', '60000', '--json'])).stdout);
  assert.equal(claimed.task_id, 'T1');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_cli_queue.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现命令行**

每个命令只做参数解析和调用 Task 11 函数；`--json` 输出结构化结果。`complete-task` 用 `--result <file>` 读取 result 信封。命令表项加在 `merge-cases` 附近。

- [ ] **Step 4: 运行测试**

Run: `node --import tsx --test tools/atd/tests/test_cli_queue.test.ts`
Expected: PASS。

- [ ] **Step 5: 加进程级并发认领测试**

在 `test_cli_queue.test.ts` 追加：先入队 6 个任务，再用 `Promise.all` 同时启动 12 个 `runCli(['claim-task', ...])` 子进程；断言返回的 `task_id` 无重复，且恰好 6 个非空。这个测试验证 `renameSync` 的跨进程原子性，覆盖 Review Focus 的并发认领。

Run: `node --import tsx --test tools/atd/tests/test_cli_queue.test.ts`
Expected: PASS；非空 `task_id` 数量为 6，无重复。

- [ ] **Step 6: 提交**

```bash
git add tools/atd/cli.ts tools/atd/tests/test_cli_queue.test.ts
git commit -m "feat(atd): expose task queue and reducer via CLI"
```

---

### Task 13: 受控 worker pool dispatcher 与 `atd_run_case_workers`

**Files:**
- Create: `packaging/dsh/lib/dispatch.js`
- Create: `packaging/dsh/workflows/worker.workflow.js`
- Modify: `packaging/dsh/workflow-tool.js`（注册 `atd_run_case_workers`）
- Modify: `packaging/dsh/workflows/design.workflow.js`（`envelope_mode` 分支）
- Test: `tools/atd/tests/test_dispatch_loop.test.ts`

**Interfaces:**
- Consumes: `runAtdCli`、`ctx.workflowEngine.start`、Task 11 队列。
- Produces:
  ```js
  export function createDispatchLoop({
    claim, complete, fail, runTask, maxWorkers = 4,
  }): Promise<{ completed: string[]; failed: string[] }>
  export async function runWorkerPool(ctx, exec, args): Promise<object>
  ```
  `worker.workflow.js` 输入 `{ envelope, prompt }`，输出 `{ status: 'completed', task_id, result }`。
  `atd_run_case_workers` 参数：`run_dir`、`stage`、`tasks`（信封数组）、`prompt`（角色 prompt）、`max_workers`。

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDispatchLoop } from '../../../packaging/dsh/lib/dispatch.js';

test('dispatch loop respects maxWorkers and retries failed tasks', async () => {
  const queue = ['T1', 'T2', 'T3', 'T4', 'T5'];
  const runs = new Map<string, number>();
  let active = 0;
  let peak = 0;
  const result = await createDispatchLoop({
    maxWorkers: 2,
    claim: async () => queue.shift() ?? null,
    complete: async (task: string) => { /* recorded by createDispatchLoop */ },
    fail: async (task: string) => { queue.push(task); },
    runTask: async (task: string) => {
      active += 1; peak = Math.max(peak, active);
      const count = (runs.get(task) ?? 0) + 1; runs.set(task, count);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (task === 'T2' && count === 1) throw new Error('flaky');
      return { ok: true };
    },
  });
  assert.ok(peak <= 2);
  assert.equal(result.completed.length, 5);
  assert.equal(runs.get('T2'), 2);
  assert.deepEqual(result.completed.sort(), ['T1', 'T2', 'T3', 'T4', 'T5']);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_dispatch_loop.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 dispatcher 与 worker**

`createDispatchLoop` 循环：一次 `claim` 最多 `maxWorkers` 个；`Promise.all` 执行；成功 `complete`，异常 `fail`；当一次 claim 返回空且没有 in-flight 时结束。`runWorkerPool`：

1. 读取 `args.stage`、`args.tasks`、`args.prompt`、`args.max_workers`。
2. 对每个 task 用 CLI `enqueue-task` 入队。
3. `createDispatchLoop` 的 `claim` 调用 `claim-task`，`complete`/`fail` 调用对应 CLI。
4. `runTask` 用 `ctx.workflowEngine.start({ script: workerScript, args: { envelope, prompt } })`。

`worker.workflow.js` 只调用一次 `agent(prompt, { label: envelope.task_id })`。

在 `design.workflow.js` 中，A6 分片默认走 `parallel()`；当 `args.envelope_mode === true` 时，改为一个 `ask('A6-envelope', ...)` 调 `atd_run_case_workers`。这里的 `ask` 只是工作流脚本调用工具的临时桥；真正的去 agent 化需要宿主驱动分段工作流（列在 Out of Scope）。默认关闭，旧 run 行为不变。

- [ ] **Step 4: 运行测试与 bundle 语法测试**

Run: `node --import tsx --test tools/atd/tests/test_dispatch_loop.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS；bundle 测试需在文件清单中加入 `lib/dispatch.js` 与 `workflows/worker.workflow.js`。

- [ ] **Step 5: 提交**

```bash
git add packaging/dsh/lib/dispatch.js packaging/dsh/workflows/worker.workflow.js packaging/dsh/workflow-tool.js packaging/dsh/workflows/design.workflow.js tools/atd/tests/test_dispatch_loop.test.ts
git commit -m "feat(dsh): add envelope worker pool for A6 case generation"
```

---

## Milestone 4 — 配置、文档与验收

### Task 14: 超时/重试预算、文档与最终验收

**Files:**
- Modify: `runtime/profiles/requirement-analyzer.agent.yaml`、`test-point-designer.agent.yaml`、`module-case-designer.agent.yaml`、`independent-reviewer.agent.yaml`
- Modify: `runtime/profiles/experience-retriever.agent.yaml`、`test-strategist.agent.yaml`、`test-modeler.agent.yaml`、`document-assembler.agent.yaml`
- Modify: `README.md`、`packaging/dsh/README.md`、`skills/atd-pipeline/SKILL.md`
- Test: `tools/atd/tests/test_agent_profiles.test.ts`（新建）

**Interfaces:**
- Consumes: 前 13 个任务。
- Produces: 每个 profile 的 `limits.timeout_seconds` / `limits.retry` 有明确值；文档描述新流程。

- [ ] **Step 1: 写失败测试**

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';
import { repoPath } from './helpers.js';

test('deep agents keep 600s/1 retry, fast agents use 300s/1 retry', () => {
  const profiles = ['requirement-analyzer', 'test-point-designer', 'module-case-designer', 'independent-reviewer', 'experience-retriever', 'test-strategist', 'test-modeler', 'document-assembler'];
  for (const name of profiles) {
    const data = parseYaml(readFileSync(repoPath('runtime', 'profiles', `${name}.agent.yaml`), 'utf8')) as any;
    assert.equal(data.agent.limits.retry, 1, name);
    assert.ok([300, 600].includes(data.agent.limits.timeout_seconds), name);
  }
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --import tsx --test tools/atd/tests/test_agent_profiles.test.ts`
Expected: FAIL（当前 `retry: 2`）。

- [ ] **Step 3: 修改 profile**

- A1/A5/A6/A8：`timeout_seconds: 600`，`retry: 1`。
- A2/A3/A4/A9：`timeout_seconds: 300`，`retry: 1`。
- 不新增模型映射；模型分层需要宿主支持，列入后续项。

- [ ] **Step 4: 更新文档**

- `README.md`：新增“效率架构”一节，说明 DAG 骨架、工具节点直连、A5/A6 分片、评审重叠、信封 worker。
- `packaging/dsh/README.md`：说明 `max_parallel`、`envelope_mode`、worker pool。
- `skills/atd-pipeline/SKILL.md`：在首次设计步骤中写明分片命令和评审重叠规则。

- [ ] **Step 5: 全量验证**

Run:
```bash
npm run typecheck
npm run test:atd
node build.mjs --target all --out /tmp/atd-build-check
```
Expected: 全部 PASS；build 退出码 0；bundle 测试通过。

- [ ] **Step 6: 性能验收**

在同一个 79 条用例的需求上重跑，并用 `run-timing` 对比：

```bash
node --import tsx tools/atd/cli.ts run-timing --run-dir <new_run> --json
```

验收标准：
- `sum_phase_ms` 相比基线下降 ≥ 35%；
- A5 与 A6 的墙钟耗时分别下降 ≥ 40%（通过分片）；
- G1–G5 全部 pass，覆盖义务总数和处置结果与基线一致；
- `run.json.gates` 无异常写入，`review-input/` 独立性测试通过。

- [ ] **Step 7: 提交**

```bash
git add runtime/profiles README.md packaging/dsh/README.md skills/atd-pipeline/SKILL.md tools/atd/tests/test_agent_profiles.test.ts
git commit -m "chore(atd): tune agent budgets and document efficiency pipeline"
```

---

## Expected Impact

| 里程碑 | 主要内容 | 预计单 run 收益 |
|---|---|---|
| M0 | `run-timing` 基线 | 0（建立证据） |
| M1 | 去工具节点 agent 化、评审重叠、A3+A4 合并 | -8~12min |
| M2 | A5/A6 分片 | -15~20min |
| M3（可选） | 信封队列、受控 worker pool、单任务重试 | -3~6min + 吞吐提升 |
| **合计** | 基线约 60min | **目标 20~35min** |

## Out of Scope

- 不做自主编排：没有 agent 自行决定阶段、门禁、ID、覆盖率，也没有 agent 之间的 peer-to-peer 协商。worker 只能从确定性队列认领任务。
- 不在本期实现宿主驱动的分段工作流（host 在 A1–A4、A5、A6 之间直接调用确定性工具，彻底去掉工具节点的 agent 桥）；它是 Task 13 的下一个演进，需要改 `runDesignWorkflow` 的启动模型。
- 不在本期实现跨 run 的常驻 worker pool；需要多 run 并发时再单独规划。
- 不在本期实现模型分层（`test-design-fast` / `test-design-deep`）；需要宿主支持 per-agent model 配置。
- 不在本期改变覆盖义务数量口径（例如按风险层减少 LOW/MEDIUM 的代表性用例）；这是质量策略决策，应单独评审。
- 不让信封流跨过硬门禁（G3/G4/G5）；speculative 执行和失效重算不在本期范围。
