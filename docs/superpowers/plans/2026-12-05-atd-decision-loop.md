# ATD 双入口决策（Decision Loop）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 ATD 流水线的人工确认/澄清/选择可以同时在 CLI 会话和控制台 Web 回答，答案只算一次，先答先赢。

**Architecture:** 工具面新增 `decisions/<id>.json` 决策记录和 `ask/answer/get/list/consume/cancel` 子命令；创建和回答写审计事件；控制台通过新的只写“回答”路由把答案交给工具面，不直接写运行状态；`buildRunStatus` 汇总 open 决策，旧的 `decision_required` 事件作为 legacy 阻塞项保留。

**Tech Stack:** Node 20+ / TypeScript / ESM / `node:test`；Fastify 控制台；React 19 + Vite + Vitest + MSW；esbuild 打包。

**Spec:** `docs/superpowers/specs/2026-12-05-atd-decision-loop-design.md`

## Global Constraints

- Node >= 20；ESM；相对导入使用 `.js` 后缀。
- 工具面与控制台错误消息用中文；机器标识符（字段名、命令名、错误码）用英文。
- 决策记录写入必须原子（`writeJsonAtomic`），读改写必须用 `runLock`（先答先赢）。
- 控制台只允许“回答”决策；不得写 `run.json.gates`、生命周期状态、产物内容或 waiver 签名。
- `answer-decision --via` 只接受 `cli` 或 `console`；不接受任何“代理代答”值。
- 决策记录不进入产物 schema 校验；新增 `schemas/decision-record.schema.json` 只用于文档和测试。
- 旧运行（只有 `decision_required` 事件、没有 `decisions/`）必须保持原有 `pending_decisions` 行为。
- 所有新测试先失败后实现；每个任务结束前运行对应测试命令。

## Review Focus

- **CLI 与控制台同时回答**：先答者赢，后答者拿到 `already_answered` 和获胜答案，不能静默覆盖。Task 3 用顺序调用、Task 12 用两个真实进程覆盖。
- **旧运行**：没有 `decisions/` 时，`pending_decisions` 与运行卡计数必须和现在一致。Task 5 覆盖。
- **已答但来源未修复**：answered 不再计入“待决策”，但 legacy 阻塞项仍显示，且不重复计数。Task 5、Task 9 覆盖。
- **控制台写安全**：错误 token、跨源 Origin、非 JSON content-type、路径穿越都必须拒绝。Task 7 覆盖。
- **不可回答的决策**：`confirm` 无选项且不允许自由文本、`allow_custom=false` 时提交自定义、过期后提交，都必须拒绝。Task 2、Task 3 覆盖。

---

### Task 1: 决策记录 schema 与校验

**Files:**
- Create: `schemas/decision-record.schema.json`
- Create: `tools/atd/decisions.ts`
- Test: `tools/atd/tests/test_decisions.test.ts`

**Interfaces:**
- Produces:
  - `type DecisionKind = 'clarify' | 'choose' | 'confirm'`
  - `type DecisionStatus = 'open' | 'answered' | 'expired' | 'cancelled'`
  - `type AnsweredVia = 'cli' | 'console'`
  - `interface DecisionOption { id: string; label: string; description?: string }`
  - `interface DecisionAnswer { option_id: string | null; text: string; custom: string | null }`
  - `interface DecisionRecord { schema_version: '1.0'; decision_id: string; run_id: string; project_id: string; phase: string; agent: string | null; kind: DecisionKind; question: string; context: string | null; options: DecisionOption[]; allow_custom: boolean; blocking: boolean; dedupe_key: string | null; source_refs: Array<Record<string, unknown>>; status: DecisionStatus; answer: DecisionAnswer | null; answered_via: AnsweredVia | null; answered_by: string | null; created_at: string; answered_at: string | null; expires_at: string | null; consumed_at: string | null }`
  - `type DecisionErrorCode = 'invalid_request' | 'invalid_option' | 'unknown_decision' | 'already_answered' | 'expired' | 'locked' | 'io_error'`
  - `class DecisionError extends Error { code: DecisionErrorCode; decision?: DecisionRecord }`
  - `function validateDecisionId(id: string): void`
  - `function validateDecisionRecord(value: unknown): DecisionRecord`
  - `function decisionPath(runDir: string, id: string): string`

- [ ] **Step 1: Write the failing tests**

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  DecisionError,
  decisionPath,
  validateDecisionId,
  validateDecisionRecord,
} from '../decisions.js';
import { repoPath } from './helpers.js';

function sample(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: '1.0',
    decision_id: 'DEC-A1-20261205T101500Z-1a2b',
    run_id: 'RUN-1',
    project_id: 'P1',
    phase: 'A1',
    agent: 'requirement-analyzer',
    kind: 'clarify',
    question: 'R-07 的退款时限？',
    context: null,
    options: [
      { id: '7d', label: '7 天' },
      { id: '15d', label: '15 天' },
    ],
    allow_custom: true,
    blocking: true,
    dedupe_key: null,
    source_refs: [{ artifact: 'conflict-ir.json', ref: 'CF-003' }],
    status: 'open',
    answer: null,
    answered_via: null,
    answered_by: null,
    created_at: '2026-12-05T10:15:00Z',
    answered_at: null,
    expires_at: null,
    consumed_at: null,
    ...overrides,
  };
}

test('accepts a valid open decision', () => {
  const record = validateDecisionRecord(sample());
  assert.equal(record.decision_id, 'DEC-A1-20261205T101500Z-1a2b');
});

test('rejects duplicate option ids', () => {
  const record = sample({
    options: [{ id: 'x', label: 'X' }, { id: 'x', label: 'Y' }],
  });
  assert.throws(
    () => validateDecisionRecord(record),
    (error: unknown) =>
      error instanceof DecisionError && error.code === 'invalid_request',
  );
});

test('rejects answered without answer', () => {
  assert.throws(
    () => validateDecisionRecord(sample({ status: 'answered' })),
    DecisionError,
  );
});

test('rejects bad decision ids', () => {
  assert.throws(() => validateDecisionId('DEC-../x'), DecisionError);
  assert.throws(() => validateDecisionId('nope'), DecisionError);
  assert.equal(
    decisionPath('/tmp/run', 'DEC-A1-20261205T101500Z-1a2b'),
    '/tmp/run/decisions/DEC-A1-20261205T101500Z-1a2b.json',
  );
});

test('decision schema is valid JSON and pins the id fields', () => {
  const schema = JSON.parse(
    readFileSync(repoPath('schemas/decision-record.schema.json'), 'utf8'),
  ) as { $id: string; required: string[] };
  assert.equal(schema.$id, 'decision-record.schema.json');
  assert.ok(schema.required.includes('decision_id'));
  assert.ok(schema.required.includes('status'));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tools/atd/tests/test_decisions.test.ts`

Expected: FAIL — cannot find module `../decisions.js`.

- [ ] **Step 3: Implement `schemas/decision-record.schema.json` and `tools/atd/decisions.ts`**

Schema: draft 2020-12, required fields from the spec, `kind`/`status`/`answered_via` enums, `decision_id` pattern `^DEC-[A-Za-z0-9._-]{1,64}$`, `options[].id` pattern `^[A-Za-z0-9._-]{1,64}$`, `additionalProperties: false` except `source_refs` items (`additionalProperties: true`).

`decisions.ts`: implement the interfaces above plus:
- `validateDecisionId`: throw `DecisionError('invalid_request', ...)` if the regex fails.
- `validateDecisionRecord`: check object shape, enums, unique option ids, non-empty question, `answered` requires `answer` + `answered_via` + `answered_at`, `open` requires `answer === null`, `expires_at` must be parseable when non-null. Return the typed record.
- `decisionPath(runDir, id)`: validate the id, return `join(runDir, 'decisions', `${id}.json`)`.
- `DecisionError` carries `code` and optional `decision`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --import tsx --test tools/atd/tests/test_decisions.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add schemas/decision-record.schema.json tools/atd/decisions.ts tools/atd/tests/test_decisions.test.ts
git commit -m "feat(atd): add decision record schema and validation"
```

---

### Task 2: 决策存储、列表、消费、取消与事件

**Files:**
- Modify: `tools/atd/decisions.ts`
- Modify: `tools/atd/events.ts`
- Test: `tools/atd/tests/test_decisions.test.ts`
- Test: `tools/atd/tests/test_events.test.ts`

**Interfaces:**
- Consumes: Task 1 types and validation.
- Produces:
  - `interface AskDecisionInput { id?: string; phase: string; agent?: string | null; kind: DecisionKind; question: string; context?: string | null; options?: DecisionOption[]; allowCustom?: boolean; blocking?: boolean; dedupeKey?: string | null; sourceRefs?: Array<Record<string, unknown>>; expiresAt?: string | null }`
  - `function effectiveStatus(record: DecisionRecord, now?: number): DecisionStatus`
  - `function askDecision(runDir: string, input: AskDecisionInput): DecisionRecord`
  - `function getDecision(runDir: string, id: string): DecisionRecord`
  - `function listDecisions(runDir: string, options?: { status?: DecisionStatus | 'all' }): { items: DecisionRecord[]; errors: string[] }`
  - `function consumeDecision(runDir: string, id: string, by?: string | null): DecisionRecord`
  - `function cancelDecision(runDir: string, id: string, reason?: string | null): DecisionRecord`
  - `EmitEventOptions` gains `decision_id?: string | null`, `kind?: string | null`, `via?: string | null`.
  - `EVENT_KINDS` gains `decision_resolved`.

- [ ] **Step 1: Write the failing tests**

Append to `tools/atd/tests/test_decisions.test.ts`:

```ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { readEvents } from '../audit.js';
import { initRun } from '../init_run.js';
import {
  askDecision,
  cancelDecision,
  consumeDecision,
  getDecision,
  listDecisions,
} from '../decisions.js';
import { tempDir } from './helpers.js';

async function makeRun(t: { after: (fn: () => void) => void }): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
}

test('ask creates a record and a decision_required event', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1',
    agent: 'requirement-analyzer',
    kind: 'clarify',
    question: 'R-07 的退款时限？',
    options: [{ id: '7d', label: '7 天' }],
    allowCustom: true,
  });
  assert.equal(decision.status, 'open');
  assert.equal(decision.run_id, 'RUN-1');
  const events = readEvents(runDir);
  assert.equal(events.at(-1)?.['event'], 'decision_required');
  assert.equal(events.at(-1)?.['decision_id'], decision.decision_id);
});

test('dedupe key returns the existing open decision', async (t) => {
  const runDir = await makeRun(t);
  const first = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q', dedupeKey: 'A1:cf:1',
  });
  const second = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q2', dedupeKey: 'A1:cf:1',
  });
  assert.equal(second.decision_id, first.decision_id);
  assert.equal(listDecisions(runDir).items.length, 1);
});

test('confirm without options or custom is rejected', async (t) => {
  const runDir = await makeRun(t);
  assert.throws(
    () => askDecision(runDir, {
      phase: 'A5', kind: 'confirm', question: '继续？',
    }),
    (error: unknown) =>
      error instanceof DecisionError && error.code === 'invalid_request',
  );
});

test('list filters, cancel, corrupt files', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  assert.equal(listDecisions(runDir, { status: 'open' }).items.length, 1);
  const cancelled = cancelDecision(runDir, decision.decision_id, 'run aborted');
  assert.equal(cancelled.status, 'cancelled');
  mkdirSync(join(runDir, 'decisions'), { recursive: true });
  writeFileSync(join(runDir, 'decisions', 'DEC-BAD.json'), '{bad', 'utf8');
  const listed = listDecisions(runDir, { status: 'all' });
  assert.equal(listed.errors.length, 1);
});

test('expired decisions are reported as expired', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
    expiresAt: '2000-01-01T00:00:00Z',
  });
  assert.equal(getDecision(runDir, decision.decision_id).status, 'expired');
});

test('unknown decision id throws unknown_decision', async (t) => {
  const runDir = await makeRun(t);
  assert.throws(
    () => getDecision(runDir, 'DEC-MISSING'),
    (error: unknown) =>
      error instanceof DecisionError && error.code === 'unknown_decision',
  );
});
```

Update the exact event-kind assertion in `tools/atd/tests/test_events.test.ts` to include `decision_resolved` (alphabetical order).

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tools/atd/tests/test_decisions.test.ts tools/atd/tests/test_events.test.ts`

Expected: FAIL — `askDecision` is not exported.

- [ ] **Step 3: Implement storage and events**

- `decisionsDir(runDir) = join(runDir, 'decisions')`.
- `askDecision` under `runLock(runDir, { timeout: 2 })`:
  - read `run.json`; missing → `DecisionError('invalid_request', ...)`.
  - if `dedupeKey`, scan `listDecisions(runDir, {status:'open'}).items` for the same key and return it.
  - explicit `id`: validate and reject if `existsSync(decisionPath(...))`.
  - auto id: `DEC-${sanitize(phase)}-${compactUtc}-${randomHex4}`.
  - default `blocking=true`, `allowCustom=false`, `options=[]`, `sourceRefs=[]`.
  - reject `kind=confirm` with empty options and `allowCustom=false`.
  - `writeJsonAtomic(decisionPath(...), record)`; `emitEvent(runDir,'decision_required',{phase,agent,message:question,decision_id,kind})`.
  - catch `LockTimeout` → `DecisionError('locked', ...)`.
- `getDecision`: read and validate; if `effectiveStatus` is `expired`, return `{...record, status:'expired'}` without writing.
- `listDecisions`: read `decisions/*.json` sorted; per-file errors become `errors` entries, not throws; filter by effective status; `all` returns everything.
- `consumeDecision`: lock, require answered, set `consumed_at=utcNow()`, atomic write.
- `cancelDecision`: lock, only open/expired → set `status:'cancelled'`, `answer:null`, atomic write, emit `decision_resolved` with `status:'cancelled'` and `via:'tool'` in the event only (not the record).
- `events.ts`: add `decision_resolved`; add optional fields to `EmitEventOptions` and the `optional` list.

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tools/atd/tests/test_decisions.test.ts tools/atd/tests/test_events.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/decisions.ts tools/atd/events.ts tools/atd/tests/test_decisions.test.ts tools/atd/tests/test_events.test.ts
git commit -m "feat(atd): add decision store and resolution events"
```

---

### Task 3: 回答先答先赢、幂等与会话通知

**Files:**
- Modify: `tools/atd/decisions.ts`
- Modify: `tools/atd/tests/helpers.ts`
- Test: `tools/atd/tests/test_decisions.test.ts`

**Interfaces:**
- Consumes: Task 2 store and lock.
- Produces:
  - `interface AnswerDecisionInput { optionId?: string | null; custom?: string | null; via: AnsweredVia; by?: string | null; noNotify?: boolean }`
  - `interface AnswerResult { ok: boolean; error?: DecisionErrorCode; message?: string; decision?: DecisionRecord; notified?: boolean }`
  - `function answerDecision(runDir: string, id: string, input: AnswerDecisionInput): AnswerResult`
  - `function buildDecisionNotification(record: DecisionRecord): string`
  - `function notifyClaudeCodeSession(record: DecisionRecord): boolean`

- [ ] **Step 1: Write the failing tests**

Append to `tools/atd/tests/test_decisions.test.ts`:

```ts
import { answerDecision, buildDecisionNotification } from '../decisions.js';

test('option answer derives text and is idempotent', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'choose', question: '选一个',
    options: [{ id: '7d', label: '7 天' }, { id: '15d', label: '15 天' }],
  });
  const first = answerDecision(runDir, decision.decision_id, {
    optionId: '7d', via: 'cli',
  });
  assert.equal(first.ok, true);
  assert.deepEqual(first.decision?.answer, {
    option_id: '7d', text: '7 天', custom: null,
  });
  assert.equal(first.decision?.answered_via, 'cli');
  const retry = answerDecision(runDir, decision.decision_id, {
    optionId: '7d', via: 'console',
  });
  assert.equal(retry.ok, true);
  const conflict = answerDecision(runDir, decision.decision_id, {
    optionId: '15d', via: 'console',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, 'already_answered');
  assert.equal(conflict.decision?.answer?.option_id, '7d');
});

test('custom answers require allow_custom', async (t) => {
  const runDir = await makeRun(t);
  const strict = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const denied = answerDecision(runDir, strict.decision_id, {
    custom: '其他', via: 'cli',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'invalid_option');

  const free = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q2', allowCustom: true,
  });
  const accepted = answerDecision(runDir, free.decision_id, {
    custom: '7 天', via: 'console',
  });
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.decision?.answer, {
    option_id: null, text: '7 天', custom: '7 天',
  });
});

test('expired decisions cannot be answered', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'confirm', question: '继续？',
    options: [{ id: 'yes', label: '是' }, { id: 'no', label: '否' }],
    expiresAt: '2000-01-01T00:00:00Z',
  });
  const result = answerDecision(runDir, decision.decision_id, {
    optionId: 'yes', via: 'cli',
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'expired');
});

test('notification text names the decision and answer', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q', allowCustom: true,
  });
  const result = answerDecision(runDir, decision.decision_id, {
    custom: '7 天', via: 'console',
  });
  assert.equal(result.ok, true);
  const text = buildDecisionNotification(result.decision as never);
  assert.ok(text.includes(decision.decision_id));
  assert.ok(text.includes('7 天'));
  assert.ok(text.includes('RUN-1'));
});

test('missing socket env means notified false', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q', allowCustom: true,
  });
  const result = answerDecision(runDir, decision.decision_id, {
    custom: 'x', via: 'console',
  });
  assert.equal(result.notified, false);
});

test('consume records when the session reads an answered decision', async (t) => {
  const runDir = await makeRun(t);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const answered = answerDecision(runDir, decision.decision_id, {
    optionId: 'yes', via: 'cli',
  });
  assert.equal(answered.ok, true);
  const consumed = consumeDecision(runDir, decision.decision_id, 'session');
  assert.ok(consumed.consumed_at);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tools/atd/tests/test_decisions.test.ts`

Expected: FAIL — `answerDecision` is not exported.

- [ ] **Step 3: Implement answer and notification**

`answerDecision`:
- `runLock(runDir, { timeout: 2 }, () => { ... })`, catch `LockTimeout` → `{ok:false,error:'locked',message}`.
- Read + validate. Missing → `unknown_decision`.
- Effective status:
  - `answered`: compare `option_id` and `custom`; same → `{ok:true,decision}`; different → `{ok:false,error:'already_answered',decision}`.
  - `expired` → `{ok:false,error:'expired',decision}`.
  - `cancelled` → `{ok:false,error:'invalid_request',message:'decision cancelled',decision}`.
- Exactly one of `optionId`/`custom` is required; both or neither → `invalid_request`.
- `optionId`: must exist in `options` → else `invalid_option`; set `answer={option_id, text: label, custom:null}`.
- `custom`: `allow_custom` must be true → else `invalid_option`; non-empty string; set `answer={option_id:null, text:custom, custom}`.
- Set `status:'answered'`, `answered_via`, `answered_by = input.by ?? (via === 'console' ? 'local:console' : 'local:session')`, `answered_at=utcNow()`; atomic write; emit `decision_resolved` with `decision_id`, `kind`, `status:'answered'`, `via`.
- After the lock, if `via==='console'` and `!noNotify`, `notified = notifyClaudeCodeSession(updated)`; otherwise `notified=false`.
- Return `{ok:true, decision: updated, notified}`.

`buildDecisionNotification(record)`: return
`ATD decision ${id} answered in console: ${answer.text}. Run ${run_id} can continue; use get-decision.`

`notifyClaudeCodeSession(record)`:
- Only when `process.env.ATD_DECISION_NOTIFY === '1'`; otherwise return false.
- Read `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN`; missing → return false.
- `spawnSync(process.execPath, ['-e', script], { env: {...process.env, ATD_NOTIFY_SOCKET, ATD_NOTIFY_TOKEN, ATD_NOTIFY_MESSAGE}, timeout: 1000 })` returning `status === 0`.
- Inline script connects to the socket, writes `JSON.stringify({type:'auth',token}) + '\n' + message`, ends.
- Document in a comment that the wire format beyond auth is unverified; failure must never fail the answer.
- 测试隔离：在 `tools/atd/tests/helpers.ts` 顶部删除
  `CLAUDE_CODE_MESSAGING_SOCKET`、`CLAUDE_CODE_MESSAGING_TOKEN`、`ATD_DECISION_NOTIFY`，
  避免测试真的向当前会话发送消息。

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tools/atd/tests/test_decisions.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/decisions.ts tools/atd/tests/test_decisions.test.ts
git commit -m "feat(atd): answer decisions first-wins and notify the session"
```

---

### Task 4: CLI 决策子命令

**Files:**
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_cli_decisions.test.ts`

**Interfaces:**
- Consumes: Task 2/3 functions.
- Produces CLI commands:
  - `ask-decision --run-dir --phase --kind --question [--context] [--option id=label[:description]]... [--allow-custom] [--blocking] [--expires-at] [--source-ref json]... [--dedupe-key] [--agent] [--id] [--json]`
  - `answer-decision --run-dir --id (--option-id id | --custom text) --via cli|console [--by] [--json] [--no-notify]`
  - `get-decision --run-dir --id [--json]`
  - `list-decisions --run-dir [--status open|answered|expired|cancelled|all] [--json]`
  - `consume-decision --run-dir --id [--by] [--json]`
  - `cancel-decision --run-dir --id [--reason] [--json]`

- [ ] **Step 1: Write the failing tests**

Create `tools/atd/tests/test_cli_decisions.test.ts`:

```ts
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { initRun } from '../init_run.js';
import { runCli, tempDir } from './helpers.js';

async function run(t: { after: (fn: () => void) => void }): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
}

test('ask/answer/get/list via the CLI', async (t) => {
  const runDir = await run(t);
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  assert.equal(asked.status, 0, asked.stderr);
  const decision = JSON.parse(asked.stdout) as { decision_id: string };
  assert.ok(decision.decision_id);

  const answered = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', decision.decision_id,
    '--option-id', '7d', '--via', 'cli', '--json',
  ]);
  assert.equal(answered.status, 0, answered.stderr);
  assert.equal(JSON.parse(answered.stdout).ok, true);

  const got = await runCli([
    'get-decision', '--run-dir', runDir, '--id', decision.decision_id, '--json',
  ]);
  assert.equal(JSON.parse(got.stdout).answer.option_id, '7d');

  const listed = await runCli([
    'list-decisions', '--run-dir', runDir, '--status', 'answered', '--json',
  ]);
  assert.equal(JSON.parse(listed.stdout).items.length, 1);
});

test('conflicting answer exits 1 with JSON', async (t) => {
  const runDir = await run(t);
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  const id = JSON.parse(asked.stdout).decision_id as string;
  await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--option-id', '7d', '--via', 'cli', '--json',
  ]);
  const conflict = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--option-id', '15d', '--via', 'console', '--json',
  ]);
  assert.equal(conflict.status, 1);
  const body = JSON.parse(conflict.stdout);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'already_answered');
  assert.equal(body.decision.answer.option_id, '7d');
});

test('rejects --via tool', async (t) => {
  const runDir = await run(t);
  const result = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'clarify', '--question', 'Q', '--allow-custom', '--json',
  ]);
  const id = JSON.parse(result.stdout).decision_id as string;
  const bad = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--custom', 'x', '--via', 'tool', '--json',
  ]);
  assert.equal(bad.status, 2);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tools/atd/tests/test_cli_decisions.test.ts`

Expected: FAIL — unknown command `ask-decision`.

- [ ] **Step 3: Implement CLI commands**

- Import `answerDecision`, `askDecision`, `cancelDecision`, `consumeDecision`, `getDecision`, `listDecisions`, `DecisionError`, `DecisionOption`.
- Add `parseDecisionOptions(values: unknown): DecisionOption[]` for `id=label[:description]`; throw `ValueError` on bad input.
- Add `parseSourceRefs(values: unknown): Array<Record<string, unknown>>`; JSON.parse each, require a plain object.
- Add `_cmd_*` functions; on `DecisionError` emit `{ok:false,error,message,decision}` with `--json` and return 1; otherwise print the error to stderr and return 1.
- Add `COMMANDS` entries with `opt('option',{append:true})`, `opt('source-ref',{append:true})`, `opt('allow-custom',{kind:'flag'})`, `opt('blocking',{kind:'flag'})`, `opt('no-notify',{kind:'flag'})`, `opt('via',{choices:['cli','console']})`, `opt('kind',{choices:['clarify','choose','confirm']})`, `opt('status',{choices:['open','answered','expired','cancelled','all']})`.
- `ask-decision` outputs the record directly with `--json`; `answer-decision` outputs `{ok:true,decision,notified}`.

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tools/atd/tests/test_cli_decisions.test.ts tools/atd/tests/test_decisions.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/cli.ts tools/atd/tests/test_cli_decisions.test.ts
git commit -m "feat(atd): add decision CLI subcommands"
```

---

### Task 5: 状态汇总与运行卡

**Files:**
- Modify: `tools/atd/status.ts`
- Modify: `tools/atd/card.ts`
- Modify: `tools/atd/tests/test_status.test.ts`
- Modify: `tools/atd/tests/test_card.test.ts`

**Interfaces:**
- Consumes: `listDecisions` from Task 2.
- Produces:
  - `buildRunStatus` adds `decisions: DecisionRecord[]` and `decision_errors: string[]`.
  - `pendingDecisions` skips `decision_required` events that have a `decision_id`.
  - `buildRunCard` counts open structured decisions when any decision records exist; otherwise legacy `pending_decisions`.

- [ ] **Step 1: Write the failing tests**

Append to `tools/atd/tests/test_status.test.ts`:

```ts
import { askDecision, answerDecision } from '../decisions.js';

test('structured decisions replace legacy pending', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  const decision = askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const open = buildRunStatus(runDir);
  assert.equal((open['decisions'] as unknown[]).length, 1);
  assert.deepEqual(open['decision_errors'], []);
  assert.equal((open['pending_decisions'] as unknown[]).length, 0);

  answerDecision(runDir, decision.decision_id, { optionId: 'yes', via: 'cli' });
  const answered = buildRunStatus(runDir);
  assert.equal((answered['decisions'] as Array<Record<string, unknown>>)[0]['status'], 'answered');
  assert.equal((answered['pending_decisions'] as unknown[]).length, 0);
});

test('legacy events without decision_id still count', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  appendEvent(runDir, { event: 'decision_required', phase: 'A1', message: 'legacy' });
  const status = buildRunStatus(runDir);
  assert.equal((status['pending_decisions'] as unknown[]).length, 1);
  assert.deepEqual(status['decisions'], []);
});

test('events with decision_id are not duplicated', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  askDecision(runDir, {
    phase: 'A1', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const status = buildRunStatus(runDir);
  assert.equal((status['pending_decisions'] as unknown[]).length, 0);
});

test('corrupt decision files are reported', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  mkdirSync(join(runDir, 'decisions'), { recursive: true });
  writeFileSync(join(runDir, 'decisions', 'DEC-BAD.json'), '{bad', 'utf8');
  const status = buildRunStatus(runDir);
  assert.equal((status['decision_errors'] as unknown[]).length, 1);
});
```

Append to `tools/atd/tests/test_card.test.ts`:

```ts
import { askDecision } from '../decisions.js';

test('card counts open structured decisions instead of legacy pending', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  appendEvent(runDir, {
    event: 'decision_required', phase: 'A5', message: 'legacy',
  });
  askDecision(runDir, {
    phase: 'A5', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const card = buildRunCard(runDir);
  assert.equal(card['pending_decisions'], 1);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tools/atd/tests/test_status.test.ts tools/atd/tests/test_card.test.ts`

Expected: FAIL — `decisions` is undefined.

- [ ] **Step 3: Implement status and card**

- `status.ts` imports `listDecisions` and `DecisionRecord`. In `pendingDecisions`, skip events where `typeof event['decision_id'] === 'string' && event['decision_id']`.
- In `buildRunStatus`:
  ```ts
  const decisionList = listDecisions(runDir, { status: 'all' });
  ...
  decisions: decisionList.items,
  decision_errors: decisionList.errors,
  ```
- `card.ts`: count:
  ```ts
  const status = buildRunStatus(runDir);
  const decisions = Array.isArray(status['decisions']) ? status['decisions'] as Array<Record<string, unknown>> : [];
  const hasStructured = decisions.length > 0;
  const openCount = decisions.filter((item) => item['status'] === 'open').length;
  const pendingLegacy = Array.isArray(status['pending_decisions']) ? status['pending_decisions'].length : 0;
  const pendingCount = hasStructured ? openCount : pendingLegacy;
  ```
  Use `pendingCount` in the returned card and `renderRunCard`.

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tools/atd/tests/test_status.test.ts tools/atd/tests/test_card.test.ts tools/atd/tests/test_decisions.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/atd/status.ts tools/atd/card.ts tools/atd/tests/test_status.test.ts tools/atd/tests/test_card.test.ts
git commit -m "feat(atd): expose decisions in run status and cards"
```

---

### Task 6: 控制台工具面决策客户端

**Files:**
- Modify: `console/src/toolPlane.ts`
- Modify: `console/test/helpers.ts`
- Test: `console/test/decisions-toolplane.test.ts`

**Interfaces:**
- Produces (in `console/src/toolPlane.ts`):
  - `interface DecisionOption`, `DecisionAnswer`, `DecisionRecord` (mirror of the tool plane types; snake_case).
  - `interface ListDecisionsResult { items: DecisionRecord[]; errors: string[] }`
  - `interface AnswerDecisionBody { option_id?: string; custom?: string }`
  - `type AnswerDecisionResult = { ok: true; decision: DecisionRecord; notified?: boolean } | { ok: false; error: string; message: string; decision?: DecisionRecord }`
  - `RunStatus` gains `decisions: DecisionRecord[]` and `decision_errors: string[]`.
  - `function listDecisions(config: ConsoleConfig, runDir: string, status?: string): Promise<ListDecisionsResult>`
  - `function getDecision(config: ConsoleConfig, runDir: string, id: string): Promise<DecisionRecord>`
  - `function answerDecision(config: ConsoleConfig, runDir: string, id: string, body: AnswerDecisionBody): Promise<AnswerDecisionResult>`
- Produces (in `console/test/helpers.ts`):
  - `function runCli(args: string[]): Promise<{ status: number; stdout: string; stderr: string }>`

- [ ] **Step 1: Write the failing test**

Create `console/test/decisions-toolplane.test.ts`:

```ts
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadConfig } from '../src/config.js';
import { answerDecision, listDecisions } from '../src/toolPlane.js';
import { TOKEN, runCli } from './helpers.js';

async function fixture(): Promise<{ root: string; runDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-decisions-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1', project_id: 'P1', dag: 'first-design',
      state: 'running', phases: {}, gates: {},
    }),
  );
  return { root, runDir };
}

test('tool plane lists and answers a decision', async () => {
  const { root, runDir } = await fixture();
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  assert.equal(asked.status, 0, asked.stderr);
  const id = JSON.parse(asked.stdout).decision_id as string;
  const config = loadConfig({ root, token: TOKEN });

  const listed = await listDecisions(config, runDir);
  assert.equal(listed.items.length, 1);

  const answered = await answerDecision(config, runDir, id, {
    option_id: '7d',
  });
  assert.equal(answered.ok, true);
  assert.equal(answered.ok && answered.decision.answer?.option_id, '7d');

  const conflict = await answerDecision(config, runDir, id, {
    option_id: '15d',
  });
  assert.equal(conflict.ok, false);
  assert.equal(!conflict.ok && conflict.error, 'already_answered');
});
```

Add to `console/test/helpers.ts`:

```ts
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

delete process.env.CLAUDE_CODE_MESSAGING_SOCKET;
delete process.env.CLAUDE_CODE_MESSAGING_TOKEN;
delete process.env.ATD_DECISION_NOTIFY;

const execFileAsync = promisify(execFile);

export async function runCli(
  args: string[],
): Promise<{ status: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--import', 'tsx', join(repoRoot, 'tools', 'atd', 'cli.ts'), ...args],
      { cwd: repoRoot, timeout: 120_000 },
    );
    return { status: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      status: typeof failure.code === 'number' ? failure.code : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
    };
  }
}
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd console && node --import tsx --test test/decisions-toolplane.test.ts`

Expected: FAIL — `answerDecision` not exported / `runCli` not exported.

- [ ] **Step 3: Implement the tool-plane client**

- Add the types.
- `listDecisions`: `execFileAsync(cli.command, [...cli.prefix, 'list-decisions', '--run-dir', runDir, '--json', ...(status ? ['--status', status] : [])])`; parse JSON; return `{items, errors}`.
- `getDecision`: call `get-decision`; parse.
- `answerDecision`: call `answer-decision --run-dir ... --id ... --via console --json` plus `--option-id` or `--custom`, with
  `env: { ...process.env, ATD_DECISION_NOTIFY: '1' }` so a console answer can wake the session.
  On error, parse `error.stdout`; if it has `ok:false`, return it; otherwise throw `HttpError(422,'tool_failed', stderr)`.
- Reuse `cliInvocation` (already private) and `execFileAsync`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd console && node --import tsx --test test/decisions-toolplane.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src/toolPlane.ts console/test/helpers.ts console/test/decisions-toolplane.test.ts
git commit -m "feat(console): add decision tool-plane client"
```

---

### Task 7: 控制台决策 API 与写保护

**Files:**
- Create: `console/src/origin.ts`
- Create: `console/src/routes/decisions.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/decisions.test.ts`

**Interfaces:**
- Consumes: Task 6 tool-plane functions.
- Produces:
  - `function assertJsonWrite(request: FastifyRequest, config: ConsoleConfig): void`
  - `function decisionRoutes(app: FastifyInstance, config: ConsoleConfig): Promise<void>`
  - Routes:
    - `GET /api/runs/:projectId/:runId/decisions?status=`
    - `GET /api/runs/:projectId/:runId/decisions/:decisionId`
    - `POST /api/runs/:projectId/:runId/decisions/:decisionId/answer`

- [ ] **Step 1: Write the failing tests**

Create `console/test/decisions.test.ts`:

```ts
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<{ root: string; runDir: string; id: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-decisions-api-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'decisions'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1', project_id: 'P1', dag: 'first-design',
      state: 'running', phases: {}, gates: {},
    }),
  );
  const id = 'DEC-A1-20261205T101500Z-1a2b';
  await writeFile(
    join(runDir, 'decisions', `${id}.json`),
    JSON.stringify({
      schema_version: '1.0', decision_id: id, run_id: 'RUN-1',
      project_id: 'P1', phase: 'A1', agent: null, kind: 'choose',
      question: '选一个', context: null,
      options: [{ id: '7d', label: '7 天' }, { id: '15d', label: '15 天' }],
      allow_custom: false, blocking: true, dedupe_key: null,
      source_refs: [], status: 'open', answer: null,
      answered_via: null, answered_by: null,
      created_at: '2026-12-05T10:15:00Z', answered_at: null,
      expires_at: null, consumed_at: null,
    }),
  );
  return { root, runDir, id };
}

test('lists decisions and answers via the tool plane', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  const list = await app.inject({
    url: '/api/runs/P1/RUN-1/decisions',
    headers: auth,
  });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items.length, 1);

  const answer = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { option_id: '7d' },
  });
  assert.equal(answer.statusCode, 200, answer.body);
  assert.equal(answer.json().decision.answer.option_id, '7d');

  const conflict = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { option_id: '15d' },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error, 'already_answered');
});

test('rejects unauthenticated, non-JSON, and cross-origin writes', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const url = `/api/runs/P1/RUN-1/decisions/${id}/answer`;

  assert.equal(
    (await app.inject({ method: 'POST', url, payload: { option_id: '7d' } }))
      .statusCode,
    401,
  );
  assert.equal(
    (await app.inject({
      method: 'POST', url,
      headers: { 'x-atd-token': TOKEN, 'content-type': 'text/plain' },
      payload: { option_id: '7d' },
    })).statusCode,
    415,
  );
  assert.equal(
    (await app.inject({
      method: 'POST', url,
      headers: {
        'x-atd-token': TOKEN,
        'content-type': 'application/json',
        origin: 'http://evil.example',
        host: '127.0.0.1:5174',
      },
      payload: { option_id: '7d' },
    })).statusCode,
    403,
  );
});

test('rejects invalid answer bodies and unknown decisions', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN, 'content-type': 'application/json' };
  const url = `/api/runs/P1/RUN-1/decisions/${id}/answer`;

  assert.equal(
    (await app.inject({ method: 'POST', url, headers: auth, payload: {} }))
      .statusCode,
    400,
  );
  assert.equal(
    (await app.inject({
      method: 'POST', url, headers: auth,
      payload: { option_id: '7d', custom: 'x' },
    })).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: '/api/runs/P1/RUN-1/decisions/DEC-MISSING/answer',
      headers: auth, payload: { option_id: '7d' },
    })).statusCode,
    404,
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd console && node --import tsx --test test/decisions.test.ts`

Expected: FAIL — 404 on the decisions route.

- [ ] **Step 3: Implement the routes and origin guard**

`console/src/origin.ts`:
- `assertJsonWrite(request, config)`:
  - `content-type` must start with `application/json`; else `HttpError(415, 'unsupported_media_type', ...)`.
  - If `origin` absent, return.
  - Build allowed origins from `request.headers.host` (`http://${host}`), its port (`http://localhost:${port}`, `http://127.0.0.1:${port}`), and `process.env.ATD_CONSOLE_DEV_ORIGIN`.
  - Reject with `HttpError(403, 'forbidden_origin', ...)` if not allowed.

`console/src/routes/decisions.ts`:
- `GET list`: `runDirFor`, `listDecisions(config, runDir, status)`.
- `GET one`: `runDirFor`, `getDecision(config, runDir, decisionId)`; map `unknown_decision` to 404 via the toolPlane throwing? `getDecision` currently throws `HttpError` from toolPlane on failure; implement it to parse the CLI's JSON error and throw `HttpError(404,'unknown_decision',...)` for that code. Or catch and map in the route. Specify: `getDecision` maps `unknown_decision` to `HttpError(404, ...)`; other failures to 422.
- `POST answer`: `assertJsonWrite`; validate body has exactly one of `option_id`/`custom` as non-empty strings; `runDirFor`; `answerDecision`; if `ok`, return; else map `error` to HTTP status via:
  ```ts
  const STATUS: Record<string, number> = {
    invalid_request: 400, invalid_option: 400, unknown_decision: 404,
    already_answered: 409, expired: 410, locked: 423, io_error: 500,
  };
  ```
  Return `reply.status(STATUS[result.error] ?? 500).send(result)`.
- `app.ts`: register `decisionRoutes` after `runRoutes`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd console && node --import tsx --test test/decisions.test.ts test/decisions-toolplane.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src/origin.ts console/src/routes/decisions.ts console/src/app.ts console/test/decisions.test.ts
git commit -m "feat(console): add decision API with write protection"
```

---

### Task 8: Web 决策面板与 API

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Create: `console/web/src/features/run/DecisionsPanel.tsx`
- Test: `console/web/src/features/run/decisions.test.tsx`

**Interfaces:**
- Consumes: `apiGet`, `apiPost`, `ApiError`.
- Produces:
  - `interface DecisionOption`, `DecisionAnswer`, `DecisionRecord` in `api/types.ts`.
  - `RunStatus` gains `decisions: DecisionRecord[]` and `decision_errors?: string[]`.
  - `getDecisions(projectId, runId, status?)`, `answerDecision(projectId, runId, decisionId, body)` in `api/endpoints.ts`.
  - `function DecisionsPanel({ status }: { status: RunStatus })`.

- [ ] **Step 1: Write the failing tests**

Create `console/web/src/features/run/decisions.test.tsx`:

```tsx
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { RunStatus } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { DecisionsPanel } from './DecisionsPanel';

function status(overrides: Partial<RunStatus> = {}): RunStatus {
  return {
    run_id: 'RUN-1', project_id: 'P1', dag: 'first-design',
    state: 'running', current_phase: 'A1', active_phases: ['A1'],
    phases: {}, gates: {}, progress: {
      total_modules: 0, finished_modules: 0, running_modules: [],
    },
    pending_decisions: [],
    decisions: [
      {
        schema_version: '1.0',
        decision_id: 'DEC-1',
        run_id: 'RUN-1', project_id: 'P1', phase: 'A1', agent: null,
        kind: 'choose', question: '退款时限？', context: null,
        options: [
          { id: '7d', label: '7 天' },
          { id: '15d', label: '15 天' },
        ],
        allow_custom: false, blocking: true, dedupe_key: null,
        source_refs: [], status: 'open', answer: null,
        answered_via: null, answered_by: null,
        created_at: '2026-12-05T10:15:00Z', answered_at: null,
        expires_at: null, consumed_at: null,
      },
    ],
    last_event_at: null,
    ...overrides,
  };
}

describe('DecisionsPanel', () => {
  it('renders options and posts the selected answer', async () => {
    const posted: unknown[] = [];
    server.use(
      http.post(
        '/api/runs/P1/RUN-1/decisions/DEC-1/answer',
        async ({ request }) => {
          posted.push(await request.json());
          return HttpResponse.json({ ok: true, decision: {} });
        },
      ),
    );

    renderWithProviders(<DecisionsPanel status={status()} />);
    fireEvent.click(screen.getByLabelText('7 天'));
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));

    await waitFor(() => {
      expect(posted).toEqual([{ option_id: '7d' }]);
    });
  });

  it('shows the conflict message when answered elsewhere', async () => {
    server.use(
      http.post(
        '/api/runs/P1/RUN-1/decisions/DEC-1/answer',
        () =>
          HttpResponse.json(
            { error: 'already_answered', message: '已在另一处回答' },
            { status: 409 },
          ),
      ),
    );

    renderWithProviders(<DecisionsPanel status={status()} />);
    fireEvent.click(screen.getByLabelText('7 天'));
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '已在另一处回答',
    );
  });

  it('renders answered decisions and legacy blockers separately', () => {
    const base = status();
    base.decisions = [
      { ...base.decisions[0], status: 'answered',
        answer: { option_id: '7d', text: '7 天', custom: null },
        answered_via: 'cli', answered_at: '2026-12-05T10:16:00Z' },
    ];
    base.pending_decisions = [
      { source: 'conflict_ir', message: 'CF-003 仍未解决' },
    ];

    renderWithProviders(<DecisionsPanel status={base} />);
    expect(screen.getByText('7 天')).toBeInTheDocument();
    expect(screen.getByText('已在会话回答')).toBeInTheDocument();
    expect(
      screen.getByRole('list', { name: '其他阻塞项' }),
    ).toHaveTextContent('CF-003 仍未解决');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm --prefix console/web test -- src/features/run/decisions.test.tsx`

Expected: FAIL — cannot resolve `DecisionsPanel`.

- [ ] **Step 3: Implement types, endpoints, and panel**

- `types.ts`: add the interfaces; add `decisions`/`decision_errors` to `RunStatus`.
- `endpoints.ts`:
  ```ts
  export function getDecisions(projectId, runId, status?) {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    return apiGet<{ items: DecisionRecord[]; errors: string[] }>(
      `${runPath(projectId, runId)}/decisions${query}`,
    );
  }
  export function answerDecision(projectId, runId, decisionId, body) {
    return apiPost<{ ok: true; decision: DecisionRecord }>(
      `${runPath(projectId, runId)}/decisions/${encodeURIComponent(decisionId)}/answer`,
      body,
    );
  }
  ```
- `DecisionsPanel`:
  - Open cards: question, phase, kind label, options as radio inputs (`aria-label={label}`), custom textarea if `allow_custom`, submit button `提交回答`.
  - `submit` uses `answerDecision`; on success, `invalidateQueries({queryKey:['run', project_id, run_id]})`; on `ApiError` 409 show `已在另一处回答，已刷新` and invalidate; 410 show `决策已过期`; other errors show the message in `role="alert"`.
  - Answered cards: answer text, `answered_via === 'cli' ? '已在会话回答' : '已在控制台回答'`, time; collapsed via `<details>`.
  - Legacy list `其他阻塞项`, `aria-label="其他阻塞项"`, read-only.
  - Empty state `暂无待决策事项` when no open/answered/legacy.
  - Disable submit while posting.

- [ ] **Step 4: Run to verify it passes**

Run: `npm --prefix console/web test -- src/features/run/decisions.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/web/src/api/types.ts console/web/src/api/endpoints.ts console/web/src/features/run/DecisionsPanel.tsx console/web/src/features/run/decisions.test.tsx
git commit -m "feat(console-web): add decision panel and API"
```

---

### Task 9: 运行详情集成与日志标签

**Files:**
- Modify: `console/web/src/features/run/RunStageView.tsx`
- Delete: `console/web/src/features/run/PendingDecisions.tsx`
- Modify: `console/web/src/features/run/RunLogsView.tsx`
- Modify: `console/web/src/features/run/stage.test.tsx`
- Modify: `console/web/src/features/run/run.test.tsx`

**Interfaces:**
- Consumes: `DecisionsPanel` from Task 8.
- Produces: stage view renders structured decisions and legacy blockers; logs label `decision_resolved`.

- [ ] **Step 1: Write the failing tests**

Update `console/web/src/features/run/stage.test.tsx`:
- Add `decisions: []`, `decision_errors: []` to the base fixture.
- Replace the “renders pending decisions” test with:

```tsx
it('renders structured decisions and legacy blockers', () => {
  const status = runStatus({
    decisions: [
      {
        schema_version: '1.0', decision_id: 'DEC-1', run_id: 'RUN-1',
        project_id: 'P1', phase: 'A5', agent: null, kind: 'clarify',
        question: '请确认退款时限', context: null,
        options: [{ id: '7d', label: '7 天' }],
        allow_custom: true, blocking: true, dedupe_key: null,
        source_refs: [], status: 'open', answer: null,
        answered_via: null, answered_by: null,
        created_at: '2026-12-04T10:00:00Z', answered_at: null,
        expires_at: null, consumed_at: null,
      },
    ],
    pending_decisions: [
      { source: '需求歧义', message: '其他阻塞', id: 'D-1' },
    ],
  });

  renderWithProviders(<RunStageView status={status} />);

  expect(screen.getByText('请确认退款时限')).toBeInTheDocument();
  expect(
    screen.getByRole('list', { name: '其他阻塞项' }),
  ).toHaveTextContent('其他阻塞');
});
```

Update `console/web/src/features/run/run.test.tsx` fixtures to add `decisions: []`, `decision_errors: []`. Update the “renders pending decisions” test in `stage.test.tsx` to the new labels (`暂无待决策事项` still valid for empty).

Add to `RunLogsView` test (or stage test): assert `decision_resolved` renders `已决策`. Use a static event fixture.

- [ ] **Step 2: Run to verify it fails**

Run: `npm --prefix console/web test -- src/features/run/stage.test.tsx`

Expected: FAIL — `DecisionsPanel` not rendered / type errors.

- [ ] **Step 3: Integrate**

- `RunStageView.tsx`: import `DecisionsPanel`; replace `<PendingDecisions status={status} />` with `<DecisionsPanel status={status} />`.
- Delete `PendingDecisions.tsx`.
- `RunLogsView.tsx`: add `decision_resolved: '已决策'` to `EVENT_LABELS`.
- Update fixtures in `run.test.tsx` and `stage.test.tsx` with `decisions: []`, `decision_errors: []`.

- [ ] **Step 4: Run to verify it passes**

Run: `npm --prefix console/web test -- src/features/run/stage.test.tsx src/features/run/run.test.tsx src/features/run/logs.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/web/src/features/run/RunStageView.tsx console/web/src/features/run/RunLogsView.tsx console/web/src/features/run/stage.test.tsx console/web/src/features/run/run.test.tsx
git rm console/web/src/features/run/PendingDecisions.tsx
git commit -m "feat(console-web): integrate decisions into run detail"
```

---

### Task 10: Claude Code 命令与 pipeline 技能

**Files:**
- Modify: `packaging/claude-code/commands/design.md`
- Modify: `packaging/claude-code/commands/change.md`
- Modify: `skills/atd-pipeline/SKILL.md`
- Modify: `tools/atd/tests/test_content_assets.test.ts`

**Interfaces:**
- Consumes: Task 4 CLI commands.
- Produces: docs that instruct the orchestrator to create decisions, ask in text, answer with `--via cli`, and never self-answer.

- [ ] **Step 1: Write the failing content tests**

Append to `tools/atd/tests/test_content_assets.test.ts`:

```ts
test('claude commands use the decision loop', () => {
  for (const file of [
    'packaging/claude-code/commands/design.md',
    'packaging/claude-code/commands/change.md',
  ]) {
    const text = readFileSync(repoPath(file), 'utf8');
    assert.ok(text.includes('ask-decision'), file);
    assert.ok(text.includes('answer-decision'), file);
    assert.ok(text.includes('--via cli'), file);
    assert.ok(!text.includes('--event decision_required'), file);
  }
});

test('pipeline skill documents decision ownership', () => {
  const text = readFileSync(repoPath('skills/atd-pipeline/SKILL.md'), 'utf8');
  assert.ok(text.includes('ask-decision'));
  assert.ok(text.includes('list-decisions'));
  assert.ok(text.includes('代理不得自答'));
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tools/atd/tests/test_content_assets.test.ts`

Expected: FAIL — docs lack `ask-decision`.

- [ ] **Step 3: Update the docs**

In `design.md`, replace the G1 `emit-event --event decision_required` block with the decision loop:
- `ask-decision` with the conflict question and options.
- “在对话里用文本列出问题与选项，等待用户回答。”
- `answer-decision --via cli` (or `--custom`).
- “如果返回 `already_answered`，使用返回的 decision；然后按答案修改 conflict IR，重跑 validate/check-gate G1。”
- “在阶段边界运行 `list-decisions --status open --json`。”

In `change.md`, do the same at the C2 `requires_confirmation` block, with `--phase C2` and `--kind choose`.

In `skills/atd-pipeline/SKILL.md`, add a “人工决策” section:
- Who creates (orchestrator only).
- `ask-decision` → text question → `answer-decision --via cli`.
- Console may answer; check `list-decisions` at boundaries.
- 代理不得自答；决策不改变门禁结论；waiver 仍走独立进程。

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tools/atd/tests/test_content_assets.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packaging/claude-code/commands/design.md packaging/claude-code/commands/change.md skills/atd-pipeline/SKILL.md tools/atd/tests/test_content_assets.test.ts
git commit -m "docs(atd): wire decision loop into host commands"
```

---

### Task 11: DSH 工具规格与文档计数

**Files:**
- Modify: `packaging/dsh/lib/tools.js`
- Modify: `packaging/dsh/README.md`
- Modify: `README.md`
- Modify: `packaging/dsh/OPEN-QUESTIONS.md`
- Modify: `runtime/capabilities/dsh.json`
- Modify: `runtime/contracts/model-output-contract.md`
- Modify: `evaluation/README.md`
- Modify: `evaluation/dsh-live-verification.md`
- Modify: `docs/superpowers/specs/2026-12-04-atd-console-design.md`
- Modify: `tools/atd/tests/test_dsh_tool_count.test.ts`

**Interfaces:**
- Consumes: Task 4 CLI commands.
- Produces DSH tools with these parameters (all require `run_dir` unless noted):
  - `atd_ask_decision`: `phase` (required), `kind` (required), `question` (required), `context`, `options` (newline-separated `id=label[:description]`), `allow_custom` (boolean), `blocking` (boolean), `expires_at`, `source_refs` (newline-separated JSON), `dedupe_key`, `agent`, `id`, `json` (boolean). `buildArgs` emits `ask-decision` and repeated `--option`/`--source-ref`.
  - `atd_answer_decision`: `id` (required), `option_id`, `custom`, `via` (required, `cli|console`), `by`, `json` (boolean), `no_notify` (boolean).
  - `atd_get_decision`: `id` (required), `json` (boolean).
  - `atd_list_decisions`: `status`, `json` (boolean).
  - `atd_consume_decision`: `id` (required), `by`, `json` (boolean).
  - `atd_cancel_decision`: `id` (required), `reason`, `json` (boolean).
- All specs use the default CLI transport and `pushOptional`; `atd_answer_decision` description must say
  “只记录人的回答；代理不得自答”.

- [ ] **Step 1: Write the failing tests**

Update `tools/atd/tests/test_dsh_tool_count.test.ts`:

```ts
test('registry declares decision tools', () => {
  const script =
    "import('./lib/tools.js').then(m => " +
    'console.log(JSON.stringify(m.TOOL_SPECS.map(t=>t.name))))';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoPath('packaging', 'dsh'),
  });
  const names = JSON.parse(String(result.stdout)) as string[];
  for (const name of [
    'atd_ask_decision',
    'atd_answer_decision',
    'atd_get_decision',
    'atd_list_decisions',
    'atd_consume_decision',
    'atd_cancel_decision',
  ]) {
    assert.ok(names.includes(name), name);
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tools/atd/tests/test_dsh_tool_count.test.ts`

Expected: FAIL — decision tools missing.

- [ ] **Step 3: Add tool specs and update docs counts**

- Add the six specs to `packaging/dsh/lib/tools.js`; follow the existing `pushOptional` pattern. `options` and `source_refs` are newline-separated strings parsed with `lines()`; flags (`allow_custom`, `blocking`, `json`, `no_notify`) are pushed only when `=== true`:
  ```js
  for (const option of lines(args.options)) argv.push('--option', option)
  for (const ref of lines(args.source_refs)) argv.push('--source-ref', ref)
  if (args.allow_custom === true) argv.push('--allow-custom')
  if (args.blocking === true) argv.push('--blocking')
  if (args.json === true) argv.push('--json')
  if (args.no_notify === true) argv.push('--no-notify')
  ```
- Run the tool count test; it will report the new count (47 if starting from 41).
- Update every doc listed in `DOCS` to the new count; add the six tool names to `packaging/dsh/README.md`.
- Update `runtime/capabilities/dsh.json` notes/count; `packaging/dsh/OPEN-QUESTIONS.md` host-level apply count.
- Update the console sections in `README.md` and `packaging/dsh/README.md`: decision answers are the only run-data write; gates/lifecycle remain read-only.
- In `docs/superpowers/specs/2026-12-04-atd-console-design.md`, add a note under the non-goals/constraints that decision answers are a controlled exception, citing the new design doc.

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tools/atd/tests/test_dsh_tool_count.test.ts tools/atd/tests/test_dsh_skeleton.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packaging/dsh/lib/tools.js packaging/dsh/README.md README.md packaging/dsh/OPEN-QUESTIONS.md runtime/capabilities/dsh.json runtime/contracts/model-output-contract.md evaluation/README.md evaluation/dsh-live-verification.md docs/superpowers/specs/2026-12-04-atd-console-design.md tools/atd/tests/test_dsh_tool_count.test.ts
git commit -m "feat(dsh): expose decision tools"
```

---

### Task 12: 端到端先答先赢与全量验证

**Files:**
- Test: `console/test/decisions-e2e.test.ts`

**Interfaces:**
- Consumes: Task 4 CLI, Task 7 HTTP API.

- [ ] **Step 1: Write the failing E2E test**

Create `console/test/decisions-e2e.test.ts`:

```ts
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN, runCli } from './helpers.js';

async function fixture(): Promise<{ root: string; runDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-decisions-e2e-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1', project_id: 'P1', dag: 'first-design',
      state: 'running', phases: {}, gates: {},
    }),
  );
  return { root, runDir };
}

test('console answer wins and CLI sees already_answered', async () => {
  const { root, runDir } = await fixture();
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  const id = JSON.parse(asked.stdout).decision_id as string;

  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN, 'content-type': 'application/json' };
  const answered = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: auth,
    payload: { option_id: '7d' },
  });
  assert.equal(answered.statusCode, 200, answered.body);

  const cliConflict = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--option-id', '15d', '--via', 'cli', '--json',
  ]);
  assert.equal(cliConflict.status, 1);
  const body = JSON.parse(cliConflict.stdout);
  assert.equal(body.error, 'already_answered');
  assert.equal(body.decision.answer.option_id, '7d');
  assert.equal(body.decision.answered_via, 'console');
  await app.close();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd console && node --import tsx --test test/decisions-e2e.test.ts`

Expected: FAIL until Tasks 4/7 are complete (if run out of order); with those done, it should pass. If it passes immediately after writing, verify the assertion is meaningful.

- [ ] **Step 3: Fix any integration gaps**

Likely failure points:
- The CLI `answer-decision` writes stdout JSON on failure; ensure the toolPlane/route preserves it.
- `run.json` minimal fixture lacks `created_at` but decisions only read `run_id`/`project_id`.
- `list-decisions` in `buildRunStatus` must not throw for the extra `decision_errors`.

- [ ] **Step 4: Run the full verification**

```bash
npm run typecheck
npm run test:atd
npm --prefix console run typecheck
npm --prefix console test
npm --prefix console/web test
node build.mjs --target all
```

Expected: all commands exit 0; `dist/claude-code` and `dist/dsh` contain `console/`, `schemas/decision-record.schema.json`, and `tools/atd/cli.js` with the new commands.

- [ ] **Step 5: Commit**

```bash
git add console/test/decisions-e2e.test.ts
git commit -m "test(console): cover first-answer-wins across CLI and web"
```

---

## Self-Review

**Spec coverage:**

- 决策记录、状态机、先答先赢、审计事件 → Tasks 1–4.
- 控制台 API、写保护、UI、SSE 刷新 → Tasks 7–9.
- 状态汇总、运行卡、legacy 行为 → Task 5.
- Claude Code / DSH 接线 → Tasks 10–11.
- 通知/唤醒 → Task 3（只有 `ATD_DECISION_NOTIFY=1` 才尝试，best-effort + 降级）；
  Task 6 在控制台回答时设置该变量。
- 打包与文档 → Tasks 10–12.
- 非目标（权限弹窗、waiver、门禁直写）→ Global Constraints + no code path writes gates.

**Gaps found and fixed:** 通知默认关闭，测试 helper 会删除
`CLAUDE_CODE_MESSAGING_SOCKET`/`TOKEN`/`ATD_DECISION_NOTIFY`，避免测试向当前会话发消息；
控制台工具面只在回答时设置 `ATD_DECISION_NOTIFY=1`。The spec's `consumed_at` is implemented
in Task 2 and tested in Task 3; `decision_errors` is implemented in Task 5; `--source-ref`
is repeatable in Task 4.

**Type consistency:** `DecisionRecord` field names are snake_case in the tool plane and console server; the web mirrors them. `answer.text` is always derived. `--via` is `cli|console` everywhere. `listDecisions` returns `{items, errors}` in both the tool plane and console client.

**Review Focus:** each line maps to the tests noted at the top (Tasks 3/5/7/9/12).

**Proportion:** plan is longer than the spec but mostly interfaces/tests; no full implementations are transcribed.
