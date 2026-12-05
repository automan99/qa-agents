# ATD 人在环评审与批注实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 ATD 首次设计与变更流水线增加项目级、按 G1–G4 / C-G1 / C-G4 门禁配置的人工确认，并在控制台提供逐条批注、批量提交、范围返工和硬门禁。

**Architecture:** 工具面新增 `hitl_config.ts` 与 `hitl.ts`，评审记录以 `reviews/<review_id>.json` 落盘；`update-phase passed` 经 CLI 检查评审；控制台只通过 toolPlane 子进程调用 CLI。Claude Code 命令走顺序路径，DSH 原生 workflow 按门禁分段停/续。

**Tech Stack:** Node.js 20+、TypeScript、`node:test`、Fastify、React 19 + Vite + Vitest、DSH workflow engine。

**Spec:** `docs/superpowers/specs/2026-12-05-atd-human-in-loop-review-design.md`

## Global Constraints

- 默认 HITL 只有 `cases=true`；`requirement`、`strategy`、`test_points` 默认 false。
- 固定 stage 名：`requirement | strategy | test_points | cases`。
- 固定门禁映射：设计 G1→A1/requirement、G2→A3/strategy、G3→A5/test_points、G4→A8/cases；变更 C-G1→C2/requirement、C-G4→C6/cases。
- 变更没有测试点阶段；`test_points` 在变更中忽略。G5 永不做 HITL。
- 未标记条目默认合格；“有问题”必须写非空 note；suggestion 可为空。
- 只有工具面写 `reviews/`、`run.json`、`gates/`；控制台写操作必须经 `console/src/toolPlane.ts` 调 CLI。
- 所有评审写操作在 `runLock(runDir, { timeout: 2 })` 内完成；文件用 `writeJsonAtomic`。
- 评审记录不进入 `artifacts/`，不参与 `validate` 的产物校验。
- 不新增运行时依赖；控制台前端复用现有 `Card`/`Badge`/`Button`/`Drawer`。
- 测试命令：
  - `npm run test:atd`
  - `npm --prefix console test`
  - `npm --prefix console/web test`
  - `npm run typecheck`
  - `npm --prefix console run typecheck`
  - `npm --prefix console/web run build`

## Review Focus

以下输入/条件最容易在实现时被忽略；每个 owning task 都必须有对应测试：

1. 评审打开后产物被改动 → 评审 stale，`submit-review` 必须拒绝，不能把旧版本批注当通过。
2. 返工改动了未标记条目 → `reopen-review` 必须 `out_of_scope_change`，不能被“默认合格”静默接受。
3. 两个入口同时提交/重开 → 先拿到 runLock 的生效，后者收到 `already_submitted` 或明确冲突，不丢数据。
4. 评审/配置文件损坏 → 列表跳过并记录错误，状态汇总不崩溃；单个读取返回 `io_error`。
5. 原生 workflow 在 HITL 门禁后重复启动或在未通过时 resume → 返回 `review_pending`，不重跑已完成段。

---

## Task 0: 记录基线

**Files:** 无

- [ ] **Step 0.1: 运行现有测试并记录结果**

Run:
```bash
npm run test:atd
npm --prefix console test
npm --prefix console/web test
```

Expected: 记录当前失败项。若已有失败，先不要修；在实施说明里注明，后续任务只对自己引入的失败负责。

---

## Stage A：工具面

### Task 1: 项目 HITL 配置与运行快照

**Files:**
- Create: `tools/atd/hitl_config.ts`
- Modify: `tools/atd/init_run.ts`
- Test: `tools/atd/tests/test_hitl_config.test.ts`

**Interfaces:**
- Produces:
  - `export type HitlStage = 'requirement' | 'strategy' | 'test_points' | 'cases'`
  - `export const HITL_STAGES: readonly HitlStage[]`
  - `export interface HitlConfig { requirement: boolean; strategy: boolean; test_points: boolean; cases: boolean }`
  - `export const DEFAULT_HITL: Readonly<HitlConfig>`（只有 `cases: true`）
  - `export function hitlConfigPath(root: string, projectId: string): string`
  - `export function loadProjectHitl(root: string, projectId: string): { config: HitlConfig; exists: boolean; path: string }`
  - `export function ensureProjectHitlConfig(root: string, projectId: string): { config: HitlConfig; created: boolean; path: string }`
  - `export function saveProjectHitl(root: string, projectId: string, updates: Partial<HitlConfig>): HitlConfig`
  - `export function validateHitlConfig(value: unknown): HitlConfig`
- Consumes: `common.ts` 的 `loadJson`、`writeJsonAtomic`、`utcNow`、`ValueError`、`isDict`。

- [ ] **Step 1: 写失败测试**

```ts
// tools/atd/tests/test_hitl_config.test.ts
test('missing config defaults to cases only and is created once', async (t) => {
  const dir = await tempDir(t);
  const first = ensureProjectHitlConfig(dir.path, 'P1');
  assert.deepEqual(first.config, { requirement: false, strategy: false, test_points: false, cases: true });
  assert.equal(first.created, true);
  const second = ensureProjectHitlConfig(dir.path, 'P1');
  assert.equal(second.created, false);
});

test('save preserves unrelated project config keys', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(hitlConfigPath(dir.path, 'P1'), JSON.stringify({ version: 1, theme: 'calm', hitl: DEFAULT_HITL }, null, 2));
  saveProjectHitl(dir.path, 'P1', { requirement: true, cases: false });
  const raw = JSON.parse(readFileSync(hitlConfigPath(dir.path, 'P1'), 'utf8'));
  assert.equal(raw.theme, 'calm');
  assert.equal(raw.hitl.requirement, true);
  assert.equal(raw.hitl.cases, false);
});

test('invalid config fails closed', async (t) => {
  const dir = await tempDir(t);
  mkdirSync(join(dir.path, 'projects', 'P1'), { recursive: true });
  writeFileSync(hitlConfigPath(dir.path, 'P1'), '{bad json');
  assert.throws(() => loadProjectHitl(dir.path, 'P1'), ValueError);
});

test('initRun snapshots hitl into run.json', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  assert.equal(run.hitl.cases, true);
  assert.equal(run.hitl.requirement, false);
  assert.equal(run.hitl.source, 'project');
  assert.equal(run.hitl.config_version, 1);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_hitl_config.test.ts`
Expected: FAIL，模块/函数不存在。

- [ ] **Step 3: 实现 `hitl_config.ts` 与 `init_run.ts`**

`hitl_config.ts` 负责读写 `<root>/projects/<projectId>/config.json` 的 `hitl` 子树：

- 文件不存在：`loadProjectHitl` 返回 `DEFAULT_HITL`、`exists:false`。
- `ensureProjectHitlConfig` 在不存在时用 `writeJsonAtomic` 写 `{version:1, hitl: {...DEFAULT_HITL}}`；已存在不覆盖。
- 文件存在但 JSON 非法、不是对象、`hitl` 不是对象、任一已知字段不是 boolean → 抛 `ValueError`，消息带路径。
- `saveProjectHitl` 读旧对象（缺失则 `{version:1}`），只合并 `hitl`，未知顶层键原样保留；四字段始终写全。
- `init_run.ts` 在文档校验通过后调用 `ensureProjectHitlConfig(root, projectId)`，在 `run` 对象加入：
  ```ts
  hitl: { ...config, source: 'project', config_version: 1, snapshot_at: utcNow() }
  ```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_hitl_config.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/hitl_config.ts tools/atd/init_run.ts tools/atd/tests/test_hitl_config.test.ts
git commit -m "feat(atd): snapshot project HITL config into runs"
```

---

### Task 2: 评审记录模型与 schema

**Files:**
- Create: `tools/atd/hitl.ts`
- Create: `schemas/review-record.schema.json`
- Test: extend `tools/atd/tests/test_reviews.test.ts`

**Interfaces:**
- Produces:
  - `export type ReviewStatus = 'open' | 'changes_requested' | 'approved' | 'cancelled'`
  - `export type ReviewItemKind = 'artifact' | 'test_point' | 'test_case'`
  - `export interface ReviewMark { item_id: string; artifact: string; item_kind: ReviewItemKind; verdict: 'problem'; note: string; suggestion: string | null; content_hash: string; created_at: string; created_by: string; carried_from: string | null }`
  - `export interface ReviewTarget { artifact: string; path: string; item_kind: ReviewItemKind; content_hash: string; item_count: number }`
  - `export interface ReviewRecord { schema_version: '1.0'; review_id: string; run_id: string; project_id: string; dag: string; stage: HitlStage; phase: string; round: number; previous_review_id: string | null; status: ReviewStatus; targets: ReviewTarget[]; item_hashes: Record<string,string>; marks: ReviewMark[]; changed_items: string[]; created_at: string; created_by: string; submitted_at: string | null; submitted_by: string | null; approved_at: string | null; approved_by: string | null; cancelled_at: string | null; cancel_reason: string | null }`
  - `export interface ReviewView extends ReviewRecord { stale: boolean; active: boolean }`
  - `export class ReviewError extends Error { code: ReviewErrorCode; review?: ReviewRecord }`
  - `export function validateReviewId(id: string): void`
  - `export function reviewPath(runDir: string, id: string): string`
  - `export function validateReviewRecord(value: unknown): ReviewRecord`
- Consumes: Task 1 的 `HitlStage`、`HitlConfig`。

- [ ] **Step 1: 写失败测试**

```ts
test('accepts a valid review record and rejects malformed ids/notes', () => {
  const record = validateReviewRecord(sampleReview());
  assert.equal(record.review_id, 'REV-cases-20261205T101500Z-1a2b');
  assert.throws(() => validateReviewId('REV-../x'), ReviewError);
  assert.throws(
    () => validateReviewRecord(sampleReview({ marks: [{ ...sampleReview().marks[0], note: '  ' }] })),
    (e) => e instanceof ReviewError && e.code === 'invalid_request',
  );
  assert.throws(() => validateReviewRecord(sampleReview({ status: 'done' })), ReviewError);
});

test('review schema pins id/status/marks', () => {
  const schema = JSON.parse(readFileSync(repoPath('schemas/review-record.schema.json'), 'utf8'));
  assert.equal(schema.$id, 'review-record.schema.json');
  for (const key of ['review_id', 'stage', 'status', 'targets', 'item_hashes', 'marks']) {
    assert.ok(schema.required.includes(key), key);
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现模型与校验**

- `reviewPath` 校验 ID 后返回 `join(runDir,'reviews',`${id}.json`)`。
- `validateReviewRecord` 至少检查：`schema_version==='1.0'`、ID 格式、stage 枚举、phase 非空、round>=1、status 枚举、targets 数组、item_hashes 对象、marks 数组、mark note 去空白非空、verdict==='problem'、时间字段可解析。
- `status==='approved'` 时 `approved_at` 必须非空；`status==='cancelled'` 时 `cancelled_at` 必须非空；其余状态对应时间字段可为空。
- `schemas/review-record.schema.json` 描述同一结构，供文档和测试使用；工具写入前用 `validateReviewRecord`，不依赖 AJV 才能运行。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/hitl.ts schemas/review-record.schema.json tools/atd/tests/test_reviews.test.ts
git commit -m "feat(atd): add review record model and schema"
```

---

### Task 3: 打开/读取/列出评审与产物哈希

**Files:**
- Modify: `tools/atd/hitl.ts`
- Test: extend `tools/atd/tests/test_reviews.test.ts`

**Interfaces:**
- Produces:
  - `export function openReview(runDir: string, input: { stage: HitlStage; phase?: string }): { review: ReviewRecord; created: boolean }`
  - `export function getReview(runDir: string, input: { id?: string; stage?: HitlStage }): ReviewView`
  - `export function listReviews(runDir: string, options?: { stage?: HitlStage; status?: ReviewStatus | 'all'; allRounds?: boolean }): { items: ReviewView[]; errors: string[] }`
  - `export function artifactPayloadHash(runDir: string, artifact: string): string`
  - `export function semanticItemHash(item: Record<string, unknown>): string`
- Consumes: `lifecycle.ts` 的 `computeContentHash`；`common.ts` 的 `canonicalJson`、`sha256Text`；`run_state.ts` 的 `updatePhase`；`events.ts` 的 `emitEvent`。

- [ ] **Step 1: 写失败测试**

先在 `test_reviews.test.ts` 顶部加 fixtures：

```ts
async function hitlRun(
  t: { after: (fn: () => void) => void },
  dag: 'first-design' | 'change' = 'first-design',
  hitl = { requirement: false, strategy: false, test_points: false, cases: true },
): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc], dag);
  const run = loadJson(join(runDir, 'run.json'));
  run.hitl = { ...hitl, source: 'project', config_version: 1, snapshot_at: utcNow() };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}

function writeTestCases(runDir: string, cases: Array<Record<string, unknown>>): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'test-case-ir.json'), {
    artifact_type: 'test_case_ir',
    schema_version: '2.0',
    test_cases: cases,
  });
}

function runPhase(runDir: string, phase: string): string | undefined {
  return (loadJson(join(runDir, 'run.json')).phases as any)?.[phase]?.status;
}

async function openCasesReview(
  t: { after: (fn: () => void) => void },
): Promise<{ runDir: string; id: string }> {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A' },
    { case_id: 'TC-002', title: 'B' },
  ]);
  recordGate(runDir, 'G4', 'pass');
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  return { runDir, id };
}
```

然后写：

```ts
test('openReview creates round 1, hashes targets, and marks phase awaiting_review', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }, { case_id: 'TC-002', title: 'B' }]);
  recordGate(runDir, 'G4', 'pass');
  const { review, created } = openReview(runDir, { stage: 'cases' });
  assert.equal(created, true);
  assert.equal(review.round, 1);
  assert.equal(review.status, 'open');
  assert.deepEqual(Object.keys(review.item_hashes).sort(), ['TC-001', 'TC-002']);
  assert.equal(runPhase(runDir, 'A8'), 'awaiting_review');
  assert.equal(lastEvent(runDir).event, 'review_opened');
});

test('openReview is idempotent and requires reopen when artifact changed', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const first = openReview(runDir, { stage: 'cases' }).review;
  assert.equal(openReview(runDir, { stage: 'cases' }).review.review_id, first.review_id);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A changed' }]);
  assert.throws(
    () => openReview(runDir, { stage: 'cases' }),
    (e) => e instanceof ReviewError && e.code === 'reopen_required',
  );
});

test('openReview rejects disabled stages, failed gates, and another active review', async (t) => {
  const runDir = await hitlRun(t, 'first-design', { requirement: true, strategy: false, test_points: false, cases: true });
  writeRequirementArtifacts(runDir);
  recordGate(runDir, 'G1', 'fail');
  assert.throws(() => openReview(runDir, { stage: 'requirement' }), (e) => e.code === 'gate_not_passed');
  recordGate(runDir, 'G1', 'pass');
  openReview(runDir, { stage: 'requirement' });
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  assert.throws(() => openReview(runDir, { stage: 'cases' }), (e) => e.code === 'another_review_open');
});

test('item hash ignores bookkeeping fields', () => {
  assert.equal(
    semanticItemHash({ case_id: 'TC-1', title: 'A', version: 1, status: 'draft' }),
    semanticItemHash({ case_id: 'TC-1', title: 'A', version: 9, status: 'active', change_status: 'modified' }),
  );
  assert.notEqual(
    semanticItemHash({ case_id: 'TC-1', title: 'A' }),
    semanticItemHash({ case_id: 'TC-1', title: 'B' }),
  );
});

test('listReviews skips corrupt review files without crashing', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  mkdirSync(join(runDir, 'reviews'), { recursive: true });
  writeFileSync(join(runDir, 'reviews', 'REV-bad.json'), '{bad json');
  const result = listReviews(runDir);
  assert.equal(result.items.length, 0);
  assert.match(result.errors[0], /REV-bad/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现目标解析与 open/get/list**

- 目标表（写死在 `hitl.ts`）：
  ```ts
  const TARGETS = {
    'first-design': {
      requirement: [{ artifact: 'requirement-ir.json', itemKind: 'artifact' }, { artifact: 'business-rule-ir.json', itemKind: 'artifact' }],
      strategy: [{ artifact: 'strategy-ir.json', itemKind: 'artifact' }],
      test_points: [{ artifact: 'test-point-ir.json', itemKind: 'test_point' }],
      cases: [{ artifact: 'test-case-ir.json', itemKind: 'test_case' }],
    },
    change: {
      requirement: [{ artifact: 'change-ir.json', itemKind: 'artifact' }],
      cases: [{ artifact: 'test-case-ir.json', itemKind: 'test_case' }],
    },
  } as const;
  ```
- `phase`：输入可省略；省略时用 `stageForPhase` 反查。输入与映射不符 → `invalid_request`。
- `openReview`：
  1. 读 `run.json`，取 `run_id/project_id/dag/hitl`。
  2. `hitl[stage] !== true` → `invalid_stage`。
  3. 有 gate 时 `run.gates[gate]` 必须为 `pass`，否则 `gate_not_passed`。
  4. 列出 active 评审：同一 stage 且产物未变 → 返回已有；另一 stage active → `another_review_open`；同一 stage 但产物变了 → `reopen_required`。
  5. 读目标产物；缺失 → `artifact_missing`。构建 `targets[]` 与 `item_hashes`。
  6. 生成 `REV-<stage>-<YYYYMMDDTHHMMSSZ>-<4hex>`，写文件，`updatePhase(runDir, phase, 'awaiting_review')`，`emitEvent('review_opened', ...)`。
- `getReview`：按 id 或 stage 找 active；返回 `{...record, stale, active}`；stale 通过重算每个 target 的 `computeContentHash` 判断。
- `listReviews`：读 `reviews/*.json`，校验；计算每个 stage 的 latest；默认只返回 latest；`allRounds` 返回全部；status 过滤；损坏文件进 `errors`。
- `artifactPayloadHash`：`computeContentHash(loadJson(join(runDir,'artifacts',artifact)))`。
- `semanticItemHash`：删除 `version`、`status`、`change_status`、`lineage` 后 `sha256Text(canonicalJson(item))`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/hitl.ts tools/atd/tests/test_reviews.test.ts
git commit -m "feat(atd): open, read, and list review rounds"
```

---

### Task 4: 标记、提交、取消与通知

**Files:**
- Modify: `tools/atd/hitl.ts`
- Create: `tools/atd/notify.ts`
- Modify: `tools/atd/decisions.ts`
- Modify: `tools/atd/tests/helpers.ts`
- Test: extend `tools/atd/tests/test_reviews.test.ts`

**Interfaces:**
- Produces:
  - `export function markReviewItem(runDir: string, id: string, input: { itemId: string; note: string; suggestion?: string | null; by?: string | null }): ReviewRecord`
  - `export function unmarkReviewItem(runDir: string, id: string, itemId: string): ReviewRecord`
  - `export function submitReview(runDir: string, id: string, input?: { by?: string | null; noNotify?: boolean }): { ok: boolean; review: ReviewRecord; notified?: boolean }`
  - `export function cancelReview(runDir: string, id: string, reason?: string | null): ReviewRecord`
  - `export function buildReviewNotification(record: ReviewRecord): string`
  - `notify.ts`: `export function notifySession(message: string, envFlag: string): boolean`
- Consumes: Task 3 的读写函数；`decisions.ts` 的 `buildDecisionNotification`。

- [ ] **Step 1: 写失败测试**

```ts
test('mark requires a non-empty note and a known item', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  assert.throws(() => markReviewItem(runDir, id, { itemId: 'TC-001', note: ' ' }), (e) => e.code === 'invalid_request');
  assert.throws(() => markReviewItem(runDir, id, { itemId: 'TC-404', note: 'x' }), (e) => e.code === 'invalid_item');
  const marked = markReviewItem(runDir, id, { itemId: 'TC-001', note: '步骤不清' });
  assert.equal(marked.marks.length, 1);
  const cleared = unmarkReviewItem(runDir, id, 'TC-001');
  assert.equal(cleared.marks.length, 0);
});

test('submit with no marks approves; with marks requests changes; repeat is rejected', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  const approved = submitReview(runDir, id, { by: 'local:console' });
  assert.equal(approved.review.status, 'approved');
  assert.equal(approved.notified, false);
  assert.throws(() => submitReview(runDir, id), (e) => e.code === 'already_submitted');
});

test('mark after submit is rejected', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  submitReview(runDir, id);
  assert.throws(() => markReviewItem(runDir, id, { itemId: 'TC-001', note: 'x' }), (e) => e.code === 'review_not_open');
});

test('submit rejects a stale review', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'changed after open' }]);
  assert.throws(() => submitReview(runDir, id), (e) => e.code === 'review_stale');
});

test('cancel only works on open/changes_requested', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  assert.equal(cancelReview(runDir, id, 'aborted').status, 'cancelled');
  assert.throws(() => cancelReview(runDir, id, 'twice'), (e) => e.code === 'invalid_request');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现标记/提交/取消与通知**

- `markReviewItem`：lock；读；status 必须 `open`；note 去空白非空；item 必须在 `item_hashes`；更新或追加 mark；`created_by` 默认 `local:session`；写；`emitEvent('review_item_marked', {review_id, stage, item_id})`。
- `unmarkReviewItem`：同上；不存在时返回原记录（幂等）或 `invalid_item`；删除后写；emit `review_item_unmarked`。
- `submitReview`：lock；status 必须 `open`；重算 stale，stale → `review_stale`；marks 为空 → `approved` + `approved_at/by`，否则 `changes_requested` + `submitted_at/by`；写；emit `review_submitted`。锁外如果 `ATD_REVIEW_NOTIFY==='1'` 且非 `noNotify`，调用 `notifySession(buildReviewNotification(review),'ATD_REVIEW_NOTIFY')`，返回 `notified`。
- `cancelReview`：status `open|changes_requested` → `cancelled` + `cancelled_at/reason`；emit `review_cancelled`。
- `notify.ts`：把 `decisions.ts` 中 `notifyClaudeCodeSession` 的 socket 逻辑搬成 `notifySession(message, envFlag)`；`decisions.ts` 的 `notifyClaudeCodeSession(record)` 保留签名，改为调用 `notifySession(buildDecisionNotification(record), 'ATD_DECISION_NOTIFY')`。
- `tests/helpers.ts` 增加 `delete process.env.ATD_REVIEW_NOTIFY`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts && npm run test:atd`
Expected: PASS；现有 decision 通知测试不回归。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/hitl.ts tools/atd/notify.ts tools/atd/decisions.ts tools/atd/tests/helpers.ts tools/atd/tests/test_reviews.test.ts
git commit -m "feat(atd): mark, submit, and cancel review rounds"
```

---

### Task 5: 重开评审、评审判定与 `update-phase` 硬门禁

**Files:**
- Modify: `tools/atd/hitl.ts`
- Modify: `tools/atd/cli.ts`（`_cmd_update_phase`）
- Test: extend `tools/atd/tests/test_reviews.test.ts`

**Interfaces:**
- Produces:
  - `export function reopenReview(runDir: string, id: string, options?: { items?: string[] }): ReviewRecord`
  - `export interface CheckReviewResult { ok: boolean; required: boolean; stage: HitlStage; review_id: string | null; status: ReviewStatus | null; error?: string; blockers: string[] }`
  - `export function checkReview(runDir: string, stage: HitlStage): CheckReviewResult`
  - `export function checkReviewForPhase(runDir: string, phase: string): CheckReviewResult | null`
- Consumes: Task 3/4 的读写函数；`recordGate` 读取 `run.json.gates`。

- [ ] **Step 1: 写失败测试**

```ts
test('reopen carries unfixed problems, drops fixed ones, and rejects out-of-scope changes', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'fix A' });
  markReviewItem(runDir, id, { itemId: 'TC-002', note: 'fix B' });
  submitReview(runDir, id);
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A fixed' },
    { case_id: 'TC-002', title: 'B unchanged' },
  ]);
  const round2 = reopenReview(runDir, id, { items: ['TC-001'] });
  assert.equal(round2.round, 2);
  assert.deepEqual(round2.marks.map((m) => m.item_id), ['TC-002']);
  assert.equal(round2.marks[0].carried_from, id);
});

test('reopen rejects unmarked changes and unchanged artifacts', async (t) => {
  const { runDir, id } = await openCasesReview(t);
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'fix A' });
  submitReview(runDir, id);
  writeTestCases(runDir, [
    { case_id: 'TC-001', title: 'A fixed' },
    { case_id: 'TC-002', title: 'B changed without mark' },
  ]);
  assert.throws(() => reopenReview(runDir, id), (e) => e.code === 'out_of_scope_change');
  const runDir2 = await hitlRun(t, 'first-design');
  writeTestCases(runDir2, [{ case_id: 'TC-001', title: 'A' }]);
  const id2 = openReview(runDir2, { stage: 'cases' }).review.review_id;
  markReviewItem(runDir2, id2, { itemId: 'TC-001', note: 'x' });
  submitReview(runDir2, id2);
  assert.throws(() => reopenReview(runDir2, id2), (e) => e.code === 'artifact_unchanged');
});

test('checkReview reports required/pending/stale/approved', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  assert.equal(checkReview(runDir, 'cases').error, 'review_required');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  assert.equal(checkReview(runDir, 'cases').error, 'review_pending');
  submitReview(runDir, id);
  assert.equal(checkReview(runDir, 'cases').ok, true);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'changed' }]);
  assert.equal(checkReview(runDir, 'cases').error, 'review_stale');
});

test('update-phase passed is blocked without approval and allowed after', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const blocked = await runCli(['update-phase', '--run-dir', runDir, '--phase', 'A8', '--status', 'passed', '--json']);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /review_required/);
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  submitReview(runDir, id);
  const ok = await runCli(['update-phase', '--run-dir', runDir, '--phase', 'A8', '--status', 'passed', '--json']);
  assert.equal(ok.status, 0, ok.stderr);
});

test('legacy runs and disabled stages skip review enforcement', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  const run = loadJson(join(runDir, 'run.json'));
  delete run.hitl;
  writeJsonAtomic(join(runDir, 'run.json'), run);
  const legacy = await runCli(['update-phase', '--run-dir', runDir, '--phase', 'A8', '--status', 'passed', '--json']);
  assert.equal(legacy.status, 0, legacy.stderr);

  const runDir2 = await hitlRun(t, 'first-design', { requirement: false, strategy: false, test_points: false, cases: false });
  const disabled = await runCli(['update-phase', '--run-dir', runDir2, '--phase', 'A8', '--status', 'passed', '--json']);
  assert.equal(disabled.status, 0, disabled.stderr);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 reopen/check 与 update-phase 检查**

- `reopenReview`：lock；按 5.5 规则：
  - gate 必须 pass；产物 payload 必须变化；读当前 targets；
  - 对每个上轮 mark：item 存在且语义哈希未变 → 带入；变了 → 丢弃；删除 → 丢弃；
  - 上轮未标记但变化/新增的 item 必须在 `options.items` 中，否则 `out_of_scope_change` 并列出 ID；
  - `changed_items` 记录允许的未标记变化 + 新增；
  - 新记录 round+1、previous_review_id、status open；旧记录不变；写；emit `review_reopened`。
- `checkReview`：无 hitl 或 `hitl[stage] !== true` → `{ok:true, required:false}`；
  找 active；无 → `review_required`；有 gate 且不是 pass → `gate_not_passed`；
  stale → `review_stale`；open/changes_requested → `review_pending`；approved → ok。
- `checkReviewForPhase`：按 `dag`/`phase` 找 stage；没有或不适用 → null；否则 `checkReview`。
- `cli.ts` `_cmd_update_phase`：在 `updatePhase` 前，如果 `status==='passed'` 且 `checkReviewForPhase` 返回非 ok，输出 `{ok:false,error,message,review_id,status}`（`--json` 时 JSON，否则 stderr 文本）并返回 1。给命令表加 `--json` flag。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_reviews.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/hitl.ts tools/atd/cli.ts tools/atd/tests/test_reviews.test.ts
git commit -m "feat(atd): reopen reviews and enforce HITL gate on phase advance"
```

---

### Task 6: CLI 子命令与事件

**Files:**
- Modify: `tools/atd/cli.ts`
- Modify: `tools/atd/events.ts`
- Test: create `tools/atd/tests/test_cli_reviews.test.ts`

**Interfaces:**
- Produces CLI commands（参数见 spec §5.8）：
  `open-review`、`get-review`、`list-reviews`、`mark-review-item`、
  `unmark-review-item`、`submit-review`、`reopen-review`、`check-review`、
  `cancel-review`、`get-hitl`、`set-hitl`。
- Consumes: Task 1/5 的函数。

- [ ] **Step 1: 写失败测试**

```ts
test('review CLI happy path', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const opened = await runCli(['open-review','--run-dir',runDir,'--stage','cases','--json']);
  const id = JSON.parse(opened.stdout).review.review_id;
  assert.equal((await runCli(['mark-review-item','--run-dir',runDir,'--id',id,'--item','TC-001','--note','x','--json'])).status, 0);
  assert.equal((await runCli(['unmark-review-item','--run-dir',runDir,'--id',id,'--item','TC-001','--json'])).status, 0);
  assert.equal((await runCli(['submit-review','--run-dir',runDir,'--id',id,'--json'])).status, 0);
  const listed = await runCli(['list-reviews','--run-dir',runDir,'--json']);
  assert.equal(JSON.parse(listed.stdout).items[0].status, 'approved');
  const check = await runCli(['check-review','--run-dir',runDir,'--stage','cases','--json']);
  assert.equal(JSON.parse(check.stdout).ok, true);
});

test('get/set hitl via CLI', async (t) => {
  const dir = await tempDir(t);
  const set = await runCli(['set-hitl','--root',dir.path,'--project','P1','--enable','requirement,cases','--disable','strategy','--json']);
  assert.equal(set.status, 0, set.stderr);
  const got = JSON.parse((await runCli(['get-hitl','--root',dir.path,'--project','P1','--json'])).stdout);
  assert.equal(got.config.requirement, true);
  assert.equal(got.config.strategy, false);
  assert.equal(got.config.cases, true);
});

test('review errors are JSON and non-zero', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  const bad = await runCli(['mark-review-item','--run-dir',runDir,'--id','REV-x','--item','TC-1','--note','x','--json']);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).error, 'unknown_review');
});

test('simultaneous submit-review has exactly one winner', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const id = JSON.parse((await runCli(['open-review','--run-dir',runDir,'--stage','cases','--json'])).stdout).review.review_id;
  const [a, b] = await Promise.all([
    runCli(['submit-review','--run-dir',runDir,'--id',id,'--json']),
    runCli(['submit-review','--run-dir',runDir,'--id',id,'--json']),
  ]);
  const winners = [a, b].filter((r) => r.status === 0);
  const losers = [a, b].filter((r) => r.status !== 0);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.match(losers[0].stdout, /already_submitted/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_cli_reviews.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 CLI 与事件**

- 事件：`events.ts` 的 `EVENT_KINDS` 加 `review_opened`、`review_item_marked`、`review_item_unmarked`、`review_submitted`、`review_reopened`、`review_cancelled`；`EmitEventOptions` 加 `review_id`、`stage`、`item_id`。
- 每个 `_cmd_*` 仿照 decision 命令：try/catch，`reviewErrorOutput(error, json)`；失败 `{ok:false,error,message,review?}`，退出 1。
- `get-review` 要求 `--id` 与 `--stage` 恰好一个；`set-hitl` 解析逗号列表，允许同时 enable/disable，拒绝重叠。
- 命令表加入 11 个命令与参数。
- `open-review` 的 `--phase` 可选；`list-reviews` 加 `--all-rounds`；`update-phase` 加 `--json`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_cli_reviews.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/cli.ts tools/atd/events.ts tools/atd/tests/test_cli_reviews.test.ts
git commit -m "feat(atd): add review and hitl CLI commands"
```

---

### Task 7: 运行状态与进度卡

**Files:**
- Modify: `tools/atd/status.ts`
- Modify: `tools/atd/card.ts`
- Test: extend `tools/atd/tests/test_status.test.ts`、`test_card.test.ts`

**Interfaces:**
- `buildRunStatus` 返回新增：`hitl`、`reviews`、`pending_reviews`、`review_errors`。
- `buildRunCard` 返回新增 `pending_reviews: number`；`renderRunCard` 文案加“待评审 n”。

- [ ] **Step 1: 写失败测试**

```ts
test('status includes hitl, active reviews, and pending count', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const id = openReview(runDir, { stage: 'cases' }).review.review_id;
  markReviewItem(runDir, id, { itemId: 'TC-001', note: 'x' });
  const status = buildRunStatus(runDir);
  assert.equal((status.hitl as any).cases, true);
  assert.equal((status.reviews as any[]).length, 1);
  assert.equal((status.pending_reviews as any[])[0].mark_count, 1);
  assert.equal(status.current_phase, 'A8');
});

test('run card counts pending reviews and renders the label', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  openReview(runDir, { stage: 'cases' });
  const card = buildRunCard(runDir);
  assert.equal(card.pending_reviews, 1);
  assert.match(renderRunCard(card), /待评审 1/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_status.test.ts tools/atd/tests/test_card.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `status.ts` import `hitlConfigForRun`（或 `loadProjectHitl`? 用 run 快照）与 `listReviews`。
- `hitl`：`run.hitl ?? null`。
- `reviews`：`listReviews(runDir, { allRounds: false }).items`，每项附 `mark_count`。
- `pending_reviews`：`reviews.filter(status open|changes_requested)`。
- `review_errors`：`listReviews(...).errors`。
- `current_phase` 的回落循环接受 `running` 与 `awaiting_review`。
- `card.ts`：`pendingReviewCount`，加入 card；`renderRunCard` 第一行加 `，待评审 ${pendingReviewCount}`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_status.test.ts tools/atd/tests/test_card.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/atd/status.ts tools/atd/card.ts tools/atd/tests/test_status.test.ts tools/atd/tests/test_card.test.ts
git commit -m "feat(atd): surface reviews in run status and run card"
```

---

### Task 8: schema、工具契约与版本锁

**Files:**
- Modify: `schemas/run-manifest.schema.json`
- Modify: `tools/atd/tool_contract.json`
- Modify: `versions.lock`
- Test: `tools/atd/tests/test_versions.test.ts`、`test_init_run.test.ts`（补断言）

**Interfaces:**
- `run-manifest.schema.json`：`phases[].status` 枚举加 `awaiting_review`；顶层允许 `hitl` 对象。
- `tool_contract.json`：加 `atd.open_review`、`atd.get_review`、`atd.list_reviews`、`atd.mark_review_item`、`atd.unmark_review_item`、`atd.submit_review`、`atd.reopen_review`、`atd.check_review`、`atd.cancel_review`、`atd.get_hitl`、`atd.set_hitl`；`contract_version` 设为 `1.14`（与 `test_versions` 的硬编码一致）。
- `versions.lock`：`tool_contract_version = "1.14"`；`core_schema_version` 递增到 `1.9`。

- [ ] **Step 1: 写失败测试**

```ts
test('run manifest schema allows hitl and awaiting_review', () => {
  const schema = JSON.parse(readFileSync(repoPath('schemas/run-manifest.schema.json'), 'utf8'));
  const statuses = schema.properties.phases.additionalProperties.properties.status.enum;
  assert.ok(statuses.includes('awaiting_review'));
  assert.ok('hitl' in schema.properties);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_versions.test.ts`
Expected: FAIL（契约版本/新 schema 断言）。

- [ ] **Step 3: 更新 schema、契约、版本**

- 只改 `hitl` 为 `{type:'object', additionalProperties:true}`，不把四字段写成必填（旧运行没有）。
- 契约条目 `inputs/outputs` 按 spec §5.8 填。
- 同步 `versions.lock`；不要改 `test_versions` 的 `1.14` 断言。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_versions.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add schemas/run-manifest.schema.json tools/atd/tool_contract.json versions.lock tools/atd/tests/test_versions.test.ts
git commit -m "feat(atd): add review schema and tool contract entries"
```

---

## Stage B：控制台

### Task 9: 控制台 toolPlane 与 reviews 路由

**Files:**
- Modify: `console/src/toolPlane.ts`
- Create: `console/src/routes/reviews.ts`
- Modify: `console/src/app.ts`
- Test: create `console/test/reviews.test.ts`

**Interfaces:**
- 在 `console/src/toolPlane.ts` 定义与工具面同形的本地接口（仿照现有
  `DecisionRecord`，不从 `tools/atd` 跨包导入）：
  `HitlStage`、`HitlConfig`、`ReviewRecord`、`ReviewView`、`ReviewMark`。
- `toolPlane.ts` 新增：
  - `listReviews(config, runDir, options: { stage?: string; status?: string; allRounds?: boolean }): Promise<{items: ReviewView[]; errors: string[]}>`
  - `getReview(config, runDir, {id?: string; stage?: string}): Promise<ReviewView>`
  - `markReviewItem(config, runDir, id, body): Promise<ReviewRecord>`
  - `unmarkReviewItem(config, runDir, id, itemId): Promise<ReviewRecord>`
  - `submitReview(config, runDir, id): Promise<{ok: boolean; review: ReviewRecord; notified?: boolean}>`
  - `getHitl(config, projectId): Promise<{config: HitlConfig; exists: boolean; path: string}>`
  - `setHitl(config, projectId, body: Partial<HitlConfig>): Promise<{config: HitlConfig}>`
- 路由：
  - `GET /api/runs/:p/:r/reviews?stage=&status=&all_rounds=1`
  - `GET /api/runs/:p/:r/reviews/:id`
  - `POST /api/runs/:p/:r/reviews/:id/marks`
  - `DELETE /api/runs/:p/:r/reviews/:id/marks/:itemId`
  - `POST /api/runs/:p/:r/reviews/:id/submit`
  - `GET /api/projects/:projectId/hitl`
  - `PUT /api/projects/:projectId/hitl`

- [ ] **Step 1: 写失败测试**

```ts
test('lists, marks, unmarks, and submits a review via the tool plane', async () => {
  const { root, runDir } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const list = await app.inject({ url: '/api/runs/P1/RUN-1/reviews', headers: auth });
  assert.equal(list.statusCode, 200);
  const id = list.json().items[0].review_id;
  const mark = await app.inject({ method: 'POST', url: `/api/runs/P1/RUN-1/reviews/${id}/marks`, headers: { ...auth, 'content-type': 'application/json' }, payload: { item_id: 'TC-001', note: 'x' } });
  assert.equal(mark.statusCode, 200, mark.body);
  const unmark = await app.inject({ method: 'DELETE', url: `/api/runs/P1/RUN-1/reviews/${id}/marks/TC-001`, headers: auth });
  assert.equal(unmark.statusCode, 200);
  const submit = await app.inject({ method: 'POST', url: `/api/runs/P1/RUN-1/reviews/${id}/submit`, headers: { ...auth, 'content-type': 'application/json' }, payload: {} });
  assert.equal(submit.statusCode, 200);
});

test('review writes reject unauthenticated and non-JSON requests', async () => {
  const { root, id } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const url = `/api/runs/P1/RUN-1/reviews/${id}/marks`;
  const noAuth = await app.inject({
    method: 'POST', url, payload: { item_id: 'TC-001', note: 'x' },
  });
  assert.equal(noAuth.statusCode, 401);
  const noJson = await app.inject({
    method: 'POST', url,
    headers: { 'x-atd-token': TOKEN },
    payload: { item_id: 'TC-001', note: 'x' },
  });
  assert.equal(noJson.statusCode, 400);
  await app.close();
});

test('get and set project hitl', async () => {
  const { root } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const put = await app.inject({ method: 'PUT', url: '/api/projects/P1/hitl', headers: { ...auth, 'content-type': 'application/json' }, payload: { requirement: true, cases: false } });
  assert.equal(put.statusCode, 200, put.body);
  const got = await app.inject({ url: '/api/projects/P1/hitl', headers: auth });
  assert.equal(got.json().config.requirement, true);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console test`
Expected: FAIL，路由/函数不存在。

- [ ] **Step 3: 实现 toolPlane 与路由**

- 仿照 `listDecisions/getDecision/answerDecision` 的 execFile + JSON 解析 + 错误映射。
- `submitReview` 设置 `env: {...process.env, ATD_REVIEW_NOTIFY:'1'}`。
- `setHitl` 把 body 转成 `--enable`/`--disable` 两个逗号列表，一次调用。
- 路由使用 `assertJsonWrite`、`runDirFor`、`safeJoin(config.root,'projects',projectId,'config.json')`（hitl 读取/写入经 CLI，路由只传 projectId）。
- 错误映射：400 invalid；404 unknown_review；409 review_not_open / already_submitted / review_stale / artifact_unchanged / out_of_scope_change；423 locked；500 io_error。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console test`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/src/toolPlane.ts console/src/routes/reviews.ts console/src/app.ts console/test/reviews.test.ts
git commit -m "feat(console): add review and project hitl routes"
```

---

### Task 10: 前端 API 类型、endpoints 与 SSE 刷新

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Create: `console/web/src/features/run/useReviewEvents.ts`
- Modify: `console/web/src/features/run/RunDetailPage.tsx`

**Interfaces:**
- 类型：`HitlConfig`、`ReviewStatus`、`ReviewMark`、`ReviewTarget`、`ReviewRecord`、`ReviewView`；`RunStatus` 加 `hitl?`、`reviews?`、`pending_reviews?`、`review_errors?`。
- endpoints：
  - `getReviews(projectId, runId, options?: { stage?: string; status?: string; allRounds?: boolean })`
  - `getReview(projectId, runId, reviewId)`
  - `markReviewItem(projectId, runId, reviewId, body: { item_id: string; note: string; suggestion?: string })`
  - `unmarkReviewItem(projectId, runId, reviewId, itemId)`
  - `submitReview(projectId, runId, reviewId)`
  - `getProjectHitl(projectId)` / `setProjectHitl(projectId, config)`
- `useReviewEvents(projectId, runId)`：监听 `review_*` 事件，invalidate `['run', projectId, runId]` 与 `['reviews', projectId, runId]`。

- [ ] **Step 1: 写失败测试**

```ts
it('builds the review query with all_rounds', async () => {
  let url = '';
  server.use(http.get('/api/runs/P1/RUN-1/reviews', ({ request }) => {
    url = request.url;
    return HttpResponse.json({ items: [], errors: [] });
  }));
  await getReviews('P1', 'RUN-1', { allRounds: true });
  expect(url).toContain('all_rounds=1');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test`
Expected: FAIL。

- [ ] **Step 3: 实现类型、endpoints、SSE hook**

- 与 `DecisionsPanel` 的 `useDecisionEvents` 同模式；`RunDetailPage` 同时调用 `useReviewEvents`。
- 查询 key 统一 `['reviews', projectId, runId]`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/api/types.ts console/web/src/api/endpoints.ts console/web/src/features/run/useReviewEvents.ts console/web/src/features/run/RunDetailPage.tsx
git commit -m "feat(console-web): add review API types and live invalidation"
```

---

### Task 11: 评审页（测试点/用例）

**Files:**
- Create: `console/web/src/features/run/RunReviewView.tsx`
- Create: `console/web/src/features/run/ReviewItems.tsx`
- Create: `console/web/src/features/run/ReviewMarkDrawer.tsx`
- Modify: `console/web/src/features/run/RunDetailPage.tsx`
- Modify: `console/web/src/features/run/RunStageView.tsx`
- Modify: `console/web/src/features/run/status.ts`
- Test: `console/web/src/features/run/reviews.test.tsx`

**Interfaces:**
- `RunReviewView` 读取 active review（`getReviews`），展示阶段/轮次/产物哈希/标记数、列表、底栏提交。
- 测试点/用例条目来自 `getTestPoints` / `getTestCases`，按 `item_id` 合并 marks。
- `ReviewMarkDrawer` 的保存调用 `markReviewItem` / `unmarkReviewItem`。

- [ ] **Step 1: 写失败测试**

```tsx
it('renders test points, requires a note, and submits problems', async () => {
  // mock GET reviews -> open cases review; GET views/test-points -> two items
  renderWithProviders(<RunReviewView projectId="P1" runId="RUN-1" />, { route: '/runs/P1/RUN-1/review' });
  expect(await screen.findByText('TC-001')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('TC-001 有问题'));
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('请填写说明');
});

it('confirms before approving zero problems and shows changes_requested state', async () => {
  // 零标记点“确认通过并继续” -> role=dialog；提交后显示“已确认通过”
  // 有标记提交 -> 显示“等待代理返工”
});

it('disables marking and submission on stale review', async () => {
  // GET review stale:true -> 显示 stale banner；按钮 disabled
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test`
Expected: FAIL。

- [ ] **Step 3: 实现评审页**

- `RunDetailPage` 的 tabs 加 `review`（仅当 `status.hitl` 有启用阶段或 `reviews.length>0`）；路由 `review` 渲染 `RunReviewView`。
- `RunStageView` 加 `ReviewPendingCard`，链接到 `/review`。
- `status.ts` 加 `awaiting_review` → “待评审” + warning tone。
- 列表：搜索、模块筛选、只看有问题；行显示状态点/ID/标题/优先级/风险。
- 详情抽屉：复用 `TestPointView`/`TestCaseView` 字段；底部“有问题”开关 + note（必填）+ suggestion（可选）。
- 底栏：`提交评审（n）`；n=0 时 `确认通过并继续`，二次确认；提交中禁用；409 刷新。
- stale banner + 禁用；历史轮次折叠展示（可用 `getReviews` 返回的 active 列表，历史在后续任务补）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunReviewView.tsx console/web/src/features/run/ReviewItems.tsx console/web/src/features/run/ReviewMarkDrawer.tsx console/web/src/features/run/RunDetailPage.tsx console/web/src/features/run/RunStageView.tsx console/web/src/features/run/status.ts console/web/src/features/run/reviews.test.tsx
git commit -m "feat(console-web): add item-level review page"
```

---

### Task 12: 整份产物评审、历史与项目默认抽屉

**Files:**
- Create: `console/web/src/features/run/ReviewArtifactPanel.tsx`
- Create: `console/web/src/features/run/ProjectHitlDrawer.tsx`
- Modify: `console/web/src/features/run/RunReviewView.tsx`
- Test: extend `console/web/src/features/run/reviews.test.tsx`

**Interfaces:**
- `ReviewArtifactPanel`：需求/策略评审展示产物卡片 + 每份产物的“有问题”说明；变更 C2 显示 `change-ir.json` 摘要（`change_id/type/target/description/requires_confirmation`），无摘要时原始 JSON 兜底。
- `ProjectHitlDrawer`：四个开关，`setProjectHitl` 一次保存；提示“只影响之后新建的运行”。

- [ ] **Step 1: 写失败测试**

```tsx
it('reviews requirement artifacts as whole documents', async () => {
  // mock GET reviews stage=requirement; GET views/requirements; 标记 requirement-ir.json -> POST mark
});
it('saves all four project hitl toggles in one request', async () => {
  // 打开抽屉，改两个开关，PUT body 包含四个布尔值
});
it('shows previous rounds as read-only history', async () => {
  // getReviews 返回两条同 stage；active 一条，历史一条；历史不可标记
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 整份 stage 的 item id 用产物文件名；标记按钮写在每份产物卡片上。
- C2 摘要从原始 artifact 读取；不新增后端 view。
- 历史用 `getReviews({allRounds:true})`（给 `getReviews` 加参数）或复用 `GET reviews?all_rounds=1`；在 `RunReviewView` 中按 `stage` 分组，active 可编辑，历史只读。
- 项目默认抽屉调 `setProjectHitl`；保存后 invalidate hitl 查询。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/ReviewArtifactPanel.tsx console/web/src/features/run/ProjectHitlDrawer.tsx console/web/src/features/run/RunReviewView.tsx console/web/src/features/run/reviews.test.tsx
git commit -m "feat(console-web): add document review, history, and project HITL settings"
```

---

## Stage C：宿主接线

### Task 13: Claude Code 首次设计命令

**Files:**
- Modify: `packaging/claude-code/commands/design.md`
- Test: create `tools/atd/tests/test_host_commands.test.ts`

**Interfaces:**
- 命令在 A1/G1、A3/G2、A5/G3、A8/G4 后分别调用：
  `open-review --stage requirement|strategy|test_points|cases --phase A1|A3|A5|A8`；
  提示控制台；收到“继续”后 `get-review`，approved → `update-phase --status passed`，changes_requested → 按 §5.11.2 返工并 `reopen-review`。
- G5 不调用 `open-review`。

- [ ] **Step 1: 写失败测试**

```ts
test('design command wires HITL at G1-G4 and not G5', () => {
  const text = command('design.md');
  for (const stage of ['requirement', 'strategy', 'test_points', 'cases']) {
    assert.ok(text.includes(`open-review`) && text.includes(`--stage ${stage}`), stage);
  }
  assert.ok(text.includes('reopen-review'));
  assert.ok(text.includes('get-review'));
  assert.ok(!/open-review[\s\S]{0,200}G5/.test(text));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_host_commands.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改 design.md**

- 每道门禁后插入 review 步骤；只在 `hitl[stage]` 启用时执行（代理先 `get-hitl` 或读 `run-status`）。
- A8 后补一条 `update-phase --phase A8 --status passed`（评审通过后）。
- 返工说明按模块只改标记条目，保留未标记条目。
- 明确“代理不得自己标记/提交评审”。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_host_commands.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packaging/claude-code/commands/design.md tools/atd/tests/test_host_commands.test.ts
git commit -m "feat(claude-code): wire HITL into design pipeline"
```

---

### Task 14: Claude Code 变更命令

**Files:**
- Modify: `packaging/claude-code/commands/change.md`
- Test: extend `tools/atd/tests/test_host_commands.test.ts`

**Interfaces:**
- C2/C-G1 → `open-review --stage requirement --phase C2`；
  C6/C-G4 → `open-review --stage cases --phase C6`；
  不出现 `--stage test_points` 或 `--stage strategy`。

- [ ] **Step 1: 写失败测试**

```ts
test('change command wires only C2 and C6 reviews', () => {
  const text = command('change.md');
  assert.ok(text.includes('--stage requirement') && text.includes('--phase C2'));
  assert.ok(text.includes('--stage cases') && text.includes('--phase C6'));
  assert.ok(!text.includes('--stage test_points'));
  assert.ok(!text.includes('--stage strategy'));
  assert.ok(text.includes('reopen-review'));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_host_commands.test.ts`
Expected: FAIL。

- [ ] **Step 3: 修改 change.md**

- C2 后、C5 置 passed 前不打开测试点评审；C6/C-G4 后打开用例评审。
- 返工只重跑受影响模块，保留未标记用例。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_host_commands.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packaging/claude-code/commands/change.md tools/atd/tests/test_host_commands.test.ts
git commit -m "feat(claude-code): wire HITL into change pipeline"
```

---

### Task 15: DSH 工具规格、技能与文档工具数

**Files:**
- Modify: `packaging/dsh/lib/tools.js`
- Modify: `skills/atd-pipeline/SKILL.md`
- Modify: `README.md`、`packaging/dsh/README.md`、`packaging/dsh/OPEN-QUESTIONS.md`、`runtime/capabilities/dsh.json`、`runtime/contracts/model-output-contract.md`、`evaluation/README.md`、`evaluation/dsh-live-verification.md`
- Test: `tools/atd/tests/test_host_packaging.test.ts`、`test_dsh_tool_count.test.ts`

**Interfaces:**
- `TOOL_SPECS` 新增 `atd_open_review`、`atd_get_review`、`atd_list_reviews`、`atd_mark_review_item`、`atd_unmark_review_item`、`atd_submit_review`、`atd_reopen_review`、`atd_check_review`、`atd_cancel_review`、`atd_get_hitl`、`atd_set_hitl`。
- `skills/atd-pipeline/SKILL.md` 增加“人在环评审”章节：决策与评审是两套记录；代理不得自标记/自提交；approved 后 `update-phase passed`；返工只改标记条目。

- [ ] **Step 1: 写失败测试**

```ts
test('DSH registry exposes review and hitl tools with argv', () => {
  const specs = toolSpecs();
  const names = specs.map((s) => s.name);
  for (const name of ['atd_open_review','atd_submit_review','atd_reopen_review','atd_check_review','atd_get_hitl','atd_set_hitl']) assert.ok(names.includes(name), name);
  assert.deepEqual(buildArgs('atd_open_review', { run_dir: 'r', stage: 'cases' }), ['open-review','--run-dir','r','--stage','cases','--json']);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_host_packaging.test.ts tools/atd/tests/test_dsh_tool_count.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现工具规格与文档**

- 每个 spec 的 `parameters` 与 CLI 选项一致；`buildArgs` 默认追加 `--json`。
- `atd_set_hitl` 接受 `enable`/`disable` 逗号字符串。
- 更新所有文档里的“N 个工具”计数（`test_dsh_tool_count` 覆盖 7 个文件）。
- 技能章节写明默认只有 cases、G5 不做 HITL、原生 workflow 分段。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_host_packaging.test.ts tools/atd/tests/test_dsh_tool_count.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packaging/dsh/lib/tools.js skills/atd-pipeline/SKILL.md README.md packaging/dsh/README.md packaging/dsh/OPEN-QUESTIONS.md runtime/capabilities/dsh.json runtime/contracts/model-output-contract.md evaluation/README.md evaluation/dsh-live-verification.md tools/atd/tests/test_host_packaging.test.ts tools/atd/tests/test_dsh_tool_count.test.ts
git commit -m "feat(dsh): expose review tools and document HITL"
```

---

### Task 16: DSH 原生 workflow 门禁分段（设计）

**Files:**
- Create: `packaging/dsh/workflows/design-seg1.workflow.js` … `design-seg5.workflow.js`
- Delete: `packaging/dsh/workflows/design.workflow.js`（或保留为兼容入口；推荐删除并更新 bundle 测试）
- Modify: `packaging/dsh/lib/workflow.js`
- Modify: `packaging/dsh/workflow-tool.js`
- Modify: `tools/atd/tests/test_dsh_bundle.test.ts`
- Test: create `tools/atd/tests/test_dsh_workflow_hitl.test.ts`

**Interfaces:**
- `runDesignWorkflow(ctx, exec, args)` 从 `args.start_segment` 开始；省略时读
  `run.json.phases`，取第一个仍有 phase 未 `passed` 的段（全 passed 则返回
  `completed`）；没有 run.json/hitl 时从 `seg1` 开始。每段完成后：
  - stage 未启用 → 继续下一段；
  - 已启用 → `open-review --stage <stage> --phase <phase>`，返回 `{status:'awaiting_review', review_id, stage, phase, next_segment}`；
  - 全部完成 → `{status:'completed', ...}`。
- 新工具 `atd_resume_design_workflow`：参数 `run_dir`、`segment`、
  可选 `max_parallel`；先 `check-review --stage <stage>`，未通过返回
  `review_pending`；通过后 `update-phase --phase <phase> --status passed`，
  从 `next_segment` 继续。
- `workflow-tool.js` 注册 resume 工具，更新 describe。

- [ ] **Step 1: 写失败测试**

```ts
test('design segments stop after enabled HITL gates', () => {
  const seg1 = readFileSync(repoPath('packaging/dsh/workflows/design-seg1.workflow.js'), 'utf8');
  assert.ok(seg1.includes("phase('A1 需求分析')"));
  assert.ok(seg1.includes('open-review --stage requirement --phase A1'));
  const workflow = readFileSync(repoPath('packaging/dsh/lib/workflow.js'), 'utf8');
  assert.ok(workflow.includes('atd_resume_design_workflow'));
  assert.ok(workflow.includes("status: 'awaiting_review'"));
  assert.ok(workflow.includes('review_pending'));
});

test('bundle includes design segments and resume tool', () => {
  // 在 test_dsh_bundle 的文件列表中加入 design-seg1..5.workflow.js；
  // workflow-tool.js 包含 atd_resume_design_workflow
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_dsh_workflow_hitl.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现分段**

- 以现有 `design.workflow.js` 为模板拆分：
  - seg1：A1，G1 后按 `requirement` 停；
  - seg2：A2–A3，G2 后按 `strategy` 停；
  - seg3：A4–A5，G3 后按 `test_points` 停；
  - seg4：A6–A8（含 A7.5/A5.5 与 G4 修复循环）；若 `test_points` 因 A5.5 stale，先在 A8 前停一次重审；G4 后按 `cases` 停；
  - seg5：A9 + G5。
- 每段结束：非 HITL phase 置 passed；HITL phase 保持 awaiting_review。
- `workflow.js` 读 `run.json.hitl`，决定是否停；启动时若有 active review → `review_pending`。
- 不修改 workflow engine；每段独立 `ctx.workflowEngine.start`。
- 尾部 resume 在 `check-review` 通过后 `update-phase passed`，再进入下一段。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_dsh_workflow_hitl.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packaging/dsh/workflows/design-seg*.workflow.js packaging/dsh/lib/workflow.js packaging/dsh/workflow-tool.js tools/atd/tests/test_dsh_workflow_hitl.test.ts tools/atd/tests/test_dsh_bundle.test.ts
git commit -m "feat(dsh): segment design workflow at HITL gates"
```

---

### Task 17: DSH 原生 workflow 门禁分段（变更）

**Files:**
- Create: `packaging/dsh/workflows/change-seg1.workflow.js` … `change-seg3.workflow.js`
- Delete: `packaging/dsh/workflows/change.workflow.js`（或保留为兼容入口；推荐删除并更新 bundle 测试）
- Modify: `packaging/dsh/lib/workflow.js`
- Modify: `packaging/dsh/workflow-tool.js`
- Modify: `tools/atd/tests/test_dsh_bundle.test.ts`
- Test: extend `tools/atd/tests/test_dsh_workflow_hitl.test.ts`

**Interfaces:**
- seg1：C1–C2，C-G1 后按 `requirement` 停；
- seg2：C3–C6，C-G4 后按 `cases` 停；
- seg3：C6B–C7。
- `atd_resume_change_workflow`：参数 `run_dir`、`segment`、可选
  `max_parallel`；同样的 check + update-phase + continue。

- [ ] **Step 1: 写失败测试**

```ts
test('change segments stop only at C-G1 and C-G4', () => {
  const seg1 = readFileSync(repoPath('packaging/dsh/workflows/change-seg1.workflow.js'), 'utf8');
  assert.ok(seg1.includes('C-G1'));
  assert.ok(seg1.includes('open-review --stage requirement --phase C2'));
  const seg2 = readFileSync(repoPath('packaging/dsh/workflows/change-seg2.workflow.js'), 'utf8');
  assert.ok(seg2.includes('open-review --stage cases --phase C6'));
  assert.ok(!seg2.includes('--stage test_points'));
  assert.ok(!seg2.includes('--stage strategy'));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_dsh_workflow_hitl.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现分段**

- 以现有 `change.workflow.js` 为模板拆分；C5 留在 seg2；C6 修复循环后 G4 停。
- 同步 `workflow.js`、`workflow-tool.js`、bundle 测试文件列表。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_dsh_workflow_hitl.test.ts tools/atd/tests/test_dsh_bundle.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packaging/dsh/workflows/change-seg*.workflow.js packaging/dsh/lib/workflow.js packaging/dsh/workflow-tool.js tools/atd/tests/test_dsh_workflow_hitl.test.ts tools/atd/tests/test_dsh_bundle.test.ts
git commit -m "feat(dsh): segment change workflow at HITL gates"
```

---

### Task 18: 文档注记、构建与全量验证

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-12-04-atd-console-design.md`
- Modify: `docs/superpowers/specs/2026-12-05-atd-decision-loop-design.md`
- Modify: `packaging/dsh/README.md`（若 Task 15 未覆盖）
- Test: 全量

- [ ] **Step 1: 更新文档**

- README：项目 HITL 配置示例、控制台评审页、默认只有 cases、G5 不做 HITL、原生 workflow 分段与 resume。
- 控制台设计：受控写路径新增 reviews 与项目 hitl 配置。
- 决策循环设计：评审与决策是两套记录。
- DSH README：工具清单、workflow 分段/续跑。

- [ ] **Step 2: 构建**

Run:
```bash
npm run build
npm run typecheck
npm --prefix console run typecheck
npm --prefix console/web run build
```

Expected: 全部成功；`dist/claude-code/console` 与 `dist/dsh/console` 包含新前端。

- [ ] **Step 3: 全量测试**

Run:
```bash
npm run test:atd
npm --prefix console test
npm --prefix console/web test
```

Expected: 全部 PASS；若有 Task 0 记录的既有失败，逐项确认不是本次引入。

- [ ] **Step 4: Commit**

```bash
git add README.md docs/superpowers/specs/2026-12-04-atd-console-design.md docs/superpowers/specs/2026-12-05-atd-decision-loop-design.md packaging/dsh/README.md
git commit -m "docs: document HITL review workflow"
```

---

## Self-Review Notes

- Spec §5.1 配置/快照 → Task 1；§5.2 阶段映射/目标 → Task 3；§5.3 记录 → Task 2；
  §5.4 状态机 → Task 3/4/5；§5.5 返工 → Task 5；§5.6 门禁/状态 → Task 5/7；
  §5.7 事件 → Task 6；§5.8 CLI → Task 6；§5.9 API → Task 9；§5.10 UI → Task 11/12；
  §5.11 接线 → Task 13/14/15；§5.12 原生 workflow → Task 16/17；
  §6 安全/审计 → Task 9/18；§7 失败模式 → 各 task 测试；§8 测试 → 各 task；
  §9 打包/文档 → Task 8/15/18；§10 分阶段 → Stage A/B/C；§12 验收 → Task 18。
- Review Focus 的 5 条分别落在：Task 5（stale）、Task 5（out_of_scope）、
  Task 4/5（并发）、Task 3/9（损坏文件）、Task 16/17（resume 重复）。
- 类型一致性：`ReviewRecord`/`ReviewView` 在 Task 2 定义；CLI、控制台、前端均复用；
  `HitlStage` 只在 `hitl_config.ts` 定义。

## 实施结果（2026-12-05）

- 已合入 `main`：`0ac0e15`（HITL 特性合并），另含 `24c9529`（main 自动化技能计数修正）。
- 最终验证：`test:atd` 1003/1003、console 62/62、console/web 144/144；
  `npm run build`、两处 typecheck、console/web build 全部通过。
- 版本与计数：`core_schema_version=1.9`、`tool_contract_version=1.17`、
  `skill_registry_version=1.8`；HITL 合入时为 76 个工具、65 个技能、
  5 个工作流工具；与 automation 工作合并后，main 当前为 77 个工具、
  67 个技能、7 个工作流工具。
- 与计划的偏差：
  - `contract_version` 实际为 1.17（分支当时已是 1.16，不是计划写的 1.14）。
  - Task 5 的 reopen 测试夹具按设计 §5.5 保持未修复条目内容不变。
  - `check-gate` 通过时绕过 HITL 的缺口在实施后补修（`3928da2`）。
- 独立复审结论：F1–F6 全部关闭，无重要遗留。4 条低风险观察已在后续修复：
  legacy workflow 旧指令（`ef2818c`）、`review_not_active` 设计/控制台映射
  （`25fe215` / `5f16c7b`）、phase/gate 锁与 mark/unmark active 轮校验
  （`25fe215`）。
