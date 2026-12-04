# ATD Console Backend (Plan 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the local Node/Fastify API that serves the ATD console: run discovery and status, artifact view models (requirements, strategy, test points, test cases, hierarchy tree), agents, capabilities, rule browsing/editing, progress events, and settings.

**Architecture:** A TypeScript Fastify server bound to `127.0.0.1`, reading only from a configured `.atd` root and the repo assets. It shells out to the Python tool plane for `run-status` and `select-rules` so gate/rule semantics are not reimplemented. Writes are limited to rule YAML files, validated through a temporary rules tree before an atomic write. The React frontend (Plan 3) consumes this API; packaging and the conversation card are Plan 4.

**Tech Stack:** Node.js 20+ (env has 22), TypeScript 5 strict, Fastify 5, `yaml` 2, `node:test` + `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-04-atd-console-design.md`

**Plan series:** Plan 1 (progress instrumentation) is complete on `master`. This is Plan 2 (backend). Plans 3 (React frontend) and 4 (packaging/DSH/conversation card) follow.

## Global Constraints

- Node.js `>=20`; TypeScript strict; ESM (`"type": "module"`); NodeNext resolution — relative imports use `.js` specifiers.
- Bind `127.0.0.1` only. Every `/api/*` request except `GET /api/health` requires `x-atd-token`; `GET /api/events` may use `?token=`. Wrong/missing token → `401 {"error":"unauthorized"}`.
- No external network at runtime and no CDN assets.
- The console is read-only for runs, artifacts, and gates. The only writes are rule YAML files (atomic, validated) and nothing else in this plan.
- Rule resolution and run status must call the Python tool plane (`python3 tools/atd/cli.py run-status|select-rules`); do not reimplement them in Node.
- All file access is confined to `config.root` (the `.atd` directory) plus read-only repo assets (`orchestration/`, `runtime/`, `skills/`, `methods/`, `rules/`).
- Project IDs, run IDs, artifact keys, and rule IDs are validated; no `..` or absolute paths.
- JSON error shape for every handled failure: `{"error": "<code>", "message": "<human readable>"}`.
- Tests: `node --import tsx --test test/*.test.ts` from `console/`. Use `app.inject()` for routes; use temp directories for run/rule fixtures.
- No LLM calls, no pipeline execution.

## Review Focus

Failure modes a reasonable user will hit, most likely first:

1. **Path traversal** through `projectId`, `runId`, artifact key, or rule ID → `400`, never read outside `config.root`; tests in Tasks 2–3 and 10.
2. **Missing/malformed run data** (`run.json`, artifact JSON, rule YAML) → `404`/`422`, never crash; legacy runs without events must list and show; tests in Tasks 2–3 and 9.
3. **Rule save correctness** — unknown fields preserved, scope directory enforced, mandatory disable/downgrade rejected, atomic write only after Python validation; tests in Task 10.
4. **Tree building with missing hierarchy fields, multi-requirement leaves, or duplicate labels** → deterministic fallback grouping, every leaf appears exactly once; tests in Task 6.
5. **Token handling** — missing/wrong token `401` on API and SSE; token never appears in settings, errors, or logs; tests in Tasks 1, 11, 12.

## File Structure

```
console/
  package.json, tsconfig.json, README.md
  src/
    config.ts            config + defaults + token
    auth.ts              token hook
    errors.ts            typed HTTP errors + JSON error shape
    paths.ts             ID validation + safe joins
    toolPlane.ts         python CLI adapter (run-status, select-rules)
    runStore.ts          run discovery/list/detail
    artifacts.ts         artifact listing/type inference/raw read
    agentsView.ts        DAG + profiles + phases/events -> agent view
    capabilities.ts      pipelines/skills/methods/agents/rules summary
    rulesStore.ts        list/detail/effective/save/enable
    ruleGuard.ts         mandatory + scope safety checks
    eventBus.ts          SSE formatting + run event polling
    app.ts               buildServer(config)
    main.ts              start server
    routes/
      health.ts, runs.ts, artifacts.ts, views.ts, agents.ts,
      capabilities.ts, rules.ts, events.ts, settings.ts
    viewModels/
      requirements.ts, strategy.ts, testPoints.ts, testCases.ts, tree.ts
  test/
    helpers.ts
    config.test.ts, auth.test.ts, paths.test.ts, runs.test.ts,
    artifacts.test.ts, views.test.ts, tree.test.ts, agents.test.ts,
    capabilities.test.ts, rules.test.ts, rules-save.test.ts,
    events.test.ts, settings.test.ts
```

---

### Task 1: Console scaffold, config, health, auth

**Files:**
- Create: `console/package.json`, `console/tsconfig.json`, `console/src/config.ts`, `console/src/auth.ts`, `console/src/errors.ts`, `console/src/app.ts`, `console/src/routes/health.ts`, `console/test/helpers.ts`, `console/test/config.test.ts`, `console/test/auth.test.ts`
- Modify: `.gitignore` (add `console/node_modules/`, `console/dist/`)
- Commit dependency lock (`console/package-lock.json`).

**Interfaces:**
- `export interface ConsoleConfig { repoRoot: string; root: string; host: string; port: number; token: string; pythonBin: string; }`
- `export function loadConfig(overrides?: Partial<ConsoleConfig>): ConsoleConfig`
  - defaults: `repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))`, `root = join(repoRoot, '.atd')`, `host = '127.0.0.1'`, `port = 5174`, `pythonBin = 'python3'`, `token = process.env.ATD_CONSOLE_TOKEN ?? randomBytes(16).toString('hex')`
- `export function buildServer(config: ConsoleConfig): FastifyInstance`
- Auth: header `x-atd-token`; `GET /api/health` exempt; `GET /api/events` also accepts query `token`.

- [ ] **Step 1: Scaffold and install**

Create `console/package.json` with scripts `build: tsc -p tsconfig.json`, `test: node --import tsx --test test/*.test.ts`, `dev: tsx watch src/main.ts`, `start: node dist/main.js`; deps `fastify@^5.2.0`, `yaml@^2.6.0`; dev deps `@types/node@^22.10.0`, `tsx@^4.19.0`, `typescript@^5.7.0`; `"engines": {"node": ">=20"}`.

Create `console/tsconfig.json`: `target ES2022`, `module NodeNext`, `moduleResolution NodeNext`, `strict true`, `outDir dist`, `rootDir src`, `skipLibCheck true`.

Run: `cd console && npm install`
Expected: `node_modules/` and `package-lock.json` created.

- [ ] **Step 2: Write the failing tests**

`console/test/helpers.ts`:

```ts
import { fileURLToPath } from 'node:url';
export const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
export const TOKEN = 'test-token';
```

`console/test/config.test.ts`:

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { repoRoot, TOKEN } from './helpers.js';

test('loadConfig defaults', () => {
  const c = loadConfig({ token: TOKEN });
  assert.equal(c.repoRoot, repoRoot);
  assert.equal(c.root, repoRoot + '/.atd');
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 5174);
  assert.equal(c.pythonBin, 'python3');
});

test('loadConfig allows overrides', () => {
  const c = loadConfig({ root: '/tmp/x', port: 6000, token: TOKEN });
  assert.equal(c.root, '/tmp/x');
  assert.equal(c.port, 6000);
});
```

`console/test/auth.test.ts`:

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

test('health is public, api requires token', async () => {
  const app = buildServer(loadConfig({ token: TOKEN }));
  app.get('/api/protected', async () => ({ ok: true }));
  await app.ready();
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/protected' })).statusCode, 401);
  assert.equal(
    (await app.inject({ url: '/api/protected', headers: { 'x-atd-token': TOKEN } })).statusCode,
    200,
  );
  await app.close();
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd console && npm test`
Expected: FAIL — `src/config.js` / `src/app.js` not found.

- [ ] **Step 4: Implement**

- `errors.ts`: `class HttpError extends Error { constructor(public status: number, public code: string, message: string) }` and `toErrorBody(err)`.
- `config.ts`: `loadConfig` returns the interface with defaults above; validate `host` is `127.0.0.1` unless overridden.
- `auth.ts`: `export function authHook(config: ConsoleConfig)` returning a Fastify `preHandler`-compatible async function; skip `GET /api/health`; read header or (for `/api/events`) `request.query.token`; throw `HttpError(401, 'unauthorized', 'missing or invalid token')`.
- `routes/health.ts`: `GET /api/health` → `{status:'ok', version:1}`.
- `app.ts`: create Fastify with `logger: false`; register health; `app.addHook('preHandler', authHook(config))`; set a global error handler returning the JSON error shape (map `HttpError`, otherwise 500 `{error:'internal', message:'internal error'}` without leaking stack).
- Add `console/node_modules/` and `console/dist/` to `.gitignore`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd console && npm test`
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add console/package.json console/package-lock.json console/tsconfig.json console/src console/test .gitignore
git commit -m "feat(console): scaffold Fastify server with config and token auth"
```

---

### Task 2: Safe paths, tool-plane adapter, run list/detail

**Files:**
- Create: `console/src/paths.ts`, `console/src/toolPlane.ts`, `console/src/runStore.ts`, `console/src/routes/runs.ts`, `console/test/paths.test.ts`, `console/test/runs.test.ts`
- Modify: `console/src/app.ts` (register run routes)

**Interfaces:**
- `assertId(value: string, label: string): string` — regex `^[A-Za-z0-9][A-Za-z0-9._-]*$`; reject `..`.
- `safeJoin(root: string, ...segments: string[]): string` — resolved path must equal root or start with `root + sep`; else `HttpError(400, 'invalid_path', ...)`.
- `export interface RunStatus { run_id: string; project_id: string; dag: string; state: string; current_phase: string | null; active_phases: string[]; phases: Record<string, { status: string; started_at?: string; finished_at?: string }>; gates: Record<string, string>; progress: { total_modules: number; finished_modules: number; running_modules: string[] }; pending_decisions: { source: string; message: string; id?: string }[]; last_event_at: string | null; }`
- `runStatus(config, runDir): Promise<RunStatus>` — `execFile(config.pythonBin, [join(config.repoRoot,'tools/atd/cli.py'),'run-status','--run-dir',runDir,'--json'])`, 10s timeout; nonzero → `HttpError(422,'tool_failed', stderr trimmed)`.
- `export interface RunListItem { projectId: string; runId: string; dag: string; state: string; currentPhase: string | null; updatedAt: string; }`
- `listRuns(config): Promise<RunListItem[]>` — walk `<root>/projects/*/runs/*/run.json`; sort by `updatedAt` desc then `runId`.
- `listProjects(config): Promise<string[]>` — directories under `<root>/projects` containing a `runs/` child; sorted.
- `getRun(config, projectId, runId): Promise<RunStatus & { runDir: string }>`.
- Routes: `GET /api/projects` → `{items}`, `GET /api/runs`, `GET /api/runs/:projectId/:runId`.

- [ ] **Step 1: Write the failing tests**

`test/paths.test.ts`: valid IDs pass; `..`, `/abs`, empty, and `a/../b` throw `HttpError` 400; `safeJoin('/tmp/root','a','b')` works; `safeJoin('/tmp/root','..')` throws.

`test/runs.test.ts`:

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { repoRoot, TOKEN } from './helpers.js';

async function fixtureRun(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, 'run.json'), JSON.stringify({
    run_id: 'RUN-1', project_id: 'P1', dag: 'first-design', state: 'running',
    created_at: '2026-12-04T10:00:00Z',
    phases: { A1: { status: 'running', started_at: '2026-12-04T10:00:01Z' } },
    gates: {},
  }));
  return root;
}

test('lists runs and returns status via the tool plane', async () => {
  const root = await fixtureRun();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const list = await app.inject({ url: '/api/runs', headers: auth });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items[0].runId, 'RUN-1');
  const projects = await app.inject({ url: '/api/projects', headers: auth });
  assert.equal(projects.statusCode, 200);
  assert.deepEqual(projects.json().items, ['P1']);
  const detail = await app.inject({ url: '/api/runs/P1/RUN-1', headers: auth });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().current_phase, 'A1');
  await app.close();
});

test('missing run is 404 and traversal is 400', async () => {
  const root = await fixtureRun();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  assert.equal((await app.inject({ url: '/api/runs/P1/NOPE', headers: auth })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/runs/P1/..%2F..%2Fetc', headers: auth })).statusCode, 400);
  await app.close();
});
```

Use the real `tools/atd/cli.py` via `repoRoot`; `run-status` on this fixture returns `current_phase: "A1"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd console && npm test`
Expected: FAIL — modules/routes missing.

- [ ] **Step 3: Implement**

`paths.ts` with the regex and `safeJoin`; `toolPlane.ts` with `execFile` promisified and `RunStatus`; `runStore.ts` with directory walk and `listRuns`/`getRun`; `routes/runs.ts` registering both endpoints with `assertId` on params and `safeJoin` for run dirs; 404 when `run.json` is absent; 422 on invalid JSON. Register in `app.ts`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add run discovery and status API"
```

---

### Task 3: Artifact listing and raw reads

**Files:**
- Create: `console/src/artifacts.ts`, `console/src/routes/artifacts.ts`, `console/test/artifacts.test.ts`
- Modify: `console/src/app.ts`

**Interfaces:**
- `export interface ArtifactEntry { key: string; file: string; artifactType: string; size: number; modifiedAt: string; artifactId?: string; }`
- `inferArtifactType(filename: string, data?: unknown): string` — prefer `data.artifact_type`; else map known filenames (`requirement-ir.json` → `requirement_ir`, `strategy-ir.json` → `strategy_ir`, `test-point-ir.json` → `test_point_ir`, `test-case-ir.json` → `test_case_ir`, `business-rule-ir.json`, `conflict-ir.json`, `change-ir.json`, `change-set.json`, `impact-ir.json`, `regression-report.json`, `review-report.json`, `risk-ir.json`, `traceability.json`, `module-plan.json`, `module-progress.json`, `document-ir-*.json` → `document_ir`, `interface-ir-*.json` → `interface_ir`, `cases/*.json` → `test_case_ir`); unknown → `unknown`.
- `listArtifacts(runDir): Promise<ArtifactEntry[]>` — only `.json` files under `artifacts/`, `key` is the relative path with `/` separators; sorted by key.
- `readArtifact(runDir, key): Promise<{key, artifactType, data}>` — reject keys with `..`, absolute paths, or non-`.json`; 404 if missing.
- Routes: `GET /api/runs/:projectId/:runId/artifacts` → `{items}`; `GET /api/runs/:projectId/:runId/artifacts/*` → artifact.

- [ ] **Step 1: Write the failing test**

Create a temp run with `artifacts/requirement-ir.json` (`artifact_type: "requirement_ir"`), `artifacts/cases/order.json` (`artifact_type: "test_case_ir"`), and `artifacts/notes.txt`. Assert list has exactly the two JSON entries with keys `requirement-ir.json` and `cases/order.json`, types inferred; raw read returns data; `../run.json` key → 400; missing → 404. Use `buildServer(loadConfig({root, token: TOKEN}))`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL — routes missing.

- [ ] **Step 3: Implement** `artifacts.ts` and `routes/artifacts.ts`; register in `app.ts`. Use `safeJoin(runDir, 'artifacts', ...key.split('/'))`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add artifact listing and raw reads"
```

---

### Task 4: Requirements and strategy view models

**Files:**
- Create: `console/src/viewModels/requirements.ts`, `console/src/viewModels/strategy.ts`, `console/src/routes/views.ts`, `console/test/views.test.ts`
- Modify: `console/src/app.ts`

**Interfaces:**
- `export interface RequirementView { id: string; title: string; description: string; type: string; priority: string; status: string; trustLevel: string; confidence: number; sourceRefs: unknown[]; ambiguities: unknown[]; coveredTestPointIds: string[]; uncovered: boolean; }`
- `requirementsView(data: Record<string, unknown>, traceability?: Record<string, unknown>): { kind: 'requirements'; items: RequirementView[] }` — map `requirements[]`; `coveredTestPointIds` from traceability edges `{from: id, to: tp, relation: 'COVERED_BY'}`; `uncovered` from `traceability.uncovered_requirements`.
- `export interface StrategyView { strategyId: string; riskLevel: string; objectives: string[]; scope: unknown; testDimensions: string[]; methods: { name: string; rationale: string; risksCovered: string[] }[]; coverageTargets: Record<string, unknown>; keyScenarios: string[]; inapplicableMethods: unknown[]; pendingItems: unknown[]; }`
- `strategyView(data): { kind: 'strategy'; strategy: StrategyView }`.
- Routes: `GET /api/runs/:projectId/:runId/views/requirements`, `GET .../views/strategy`.
- Behavior: missing artifact → 404 `artifact_not_found`; invalid artifact shape → 422 `invalid_artifact`.

- [ ] **Step 1: Write the failing test**

Use a temp run with `requirement-ir.json` containing one requirement (`REQ-1`, new optional `feature_ref/layer/sub_feature_ref` absent), `strategy-ir.json` matching the golden shape, and `traceability.json` with an edge `{from:'REQ-1',to:'TP-1',relation:'COVERED_BY'}` and `uncovered_requirements: []`. Assert requirement view fields and `coveredTestPointIds: ['TP-1']`; strategy view fields (`strategyId`, `methods[0].name`, `riskLevel`). Missing strategy artifact → 404.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** the view models and routes; load artifacts via `readArtifact`; load traceability if present; map fields exactly; register routes.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add requirement and strategy view models"
```

---

### Task 5: Test point and test case view models

**Files:**
- Create: `console/src/viewModels/testPoints.ts`, `console/src/viewModels/testCases.ts`, `console/test/test-points-cases.test.ts`
- Modify: `console/src/routes/views.ts`

**Interfaces:**
- `export interface TestPointView { id: string; title: string; module: string; category: string; priority?: string; riskLevel?: string; status: string; requirementIds: string[]; ruleIds: string[]; designMethods: string[]; coverageDimensions: string[]; interfaceRefs: unknown[]; expectedSummary?: string; sourceRefs: unknown[]; }`
- `testPointsView(data): { kind: 'test_points'; items: TestPointView[] }` — field renames are exact (`design_methods`→`designMethods`, `requirement_ids`→`requirementIds`, `risk_level`→`riskLevel`, `coverage_dimensions`→`coverageDimensions`, `interface_refs`→`interfaceRefs`, `expected_summary`→`expectedSummary`); optional fields default to `[]`/`undefined`.
- `export interface TestCaseView { caseId: string; title: string; module: string; priority: string; testType: string; designMethod: string; preconditions: string[]; testData: unknown[]; steps: string[]; expectedResults: string[]; coverageDimensions: string[]; interfaceRefs: unknown[]; requirementIds: string[]; testPointIds: string[]; riskLevel?: string; version: number; changeStatus: string; status: string; }`
- `testCasesView(data): { kind: 'test_cases'; items: TestCaseView[] }`.
- Routes: `GET .../views/test-points`, `GET .../views/test-cases`.

- [ ] **Step 1: Write the failing test**

Fixture test-point IR with one point including `priority: 'P0'`, `coverage_dimensions: ['state_transition']`, `interface_refs: [{operation_id:'cancelOrder'}]`, `expected_summary: 'cancelled'`; fixture test-case IR with one case. Assert all mapped fields and defaults for a second legacy point without optional fields (`coverageDimensions: []`, `interfaceRefs: []`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** both view models and routes; register.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add test point and test case view models"
```

---

### Task 6: Hierarchy tree builder

**Files:**
- Create: `console/src/viewModels/tree.ts`, `console/test/tree.test.ts`
- Modify: `console/src/routes/views.ts`

**Interfaces:**
- `export interface TreeNode { id: string; kind: 'feature' | 'layer' | 'sub_feature' | 'requirement' | 'unassigned'; label: string; count: number; riskLevel?: string; children: TreeNode[]; leaves: { id: string; title: string; priority?: string; riskLevel?: string }[]; }`
- `buildTree(requirements: unknown[], leaves: unknown[], options: { type: 'test_points' | 'test_cases'; layers?: string[] }): TreeNode[]`
  - Normalize leaves: test points use `id/title/priority/risk_level/requirement_ids/module`; test cases use `case_id/title/priority/risk_level/requirement_ids/module`.
  - For each leaf, `primaryRequirementId` = first `requirement_ids` present in the requirement map; if none, synthetic requirement `{id:'UNMAPPED', feature_ref: leaf.module || '未分类特性', layer:'未分层'}`.
  - Path: `feature = req.feature_ref || leaf.module || '未分类特性'`; `layer = req.layer || '未分层'`; `sub_feature = req.sub_feature_ref` (optional); `requirement` node label `${req.id} ${req.title}`.
  - If a requirement is missing `sub_feature_ref`, the requirement node sits directly under the layer (no empty sub-feature node).
  - Every leaf appears exactly once; counts are leaf counts; `riskLevel` is the max of leaves (`LOW < MEDIUM < HIGH < CRITICAL`).
  - Order: features by first appearance; layers by `options.layers` order then first appearance; sub-features/requirements/leaves by id.
- Route: `GET .../tree?type=test_points|test_cases` → `{kind:'tree', type, roots}`; reads requirements artifact, the chosen leaf artifact, and optional `<projectDir>/console/structure.json` `{"layers": [...]}`; default layers `['UI','系统','子系统','EE']`.

- [ ] **Step 1: Write the failing tests**

Cases:
1. Full hierarchy: requirements with `feature_ref:'订单'`, `layer:'系统'`, `sub_feature_ref:'超时取消'`; two points; assert path `订单/系统/超时取消/REQ-1` and counts.
2. Small requirement: no `sub_feature_ref`; requirement node directly under layer; no empty sub-feature.
3. Legacy fallback: no `feature_ref/layer`; points with `module:'order'`; feature `order`, layer `未分层`, requirement node.
4. Multi-requirement leaf: `requirement_ids: ['REQ-1','REQ-2']` attaches only under REQ-1; both requirements still appear if they have other leaves; no duplicate leaf.
5. Determinism/risk: order stable; parent `riskLevel` is max.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** `buildTree` and the route; read structure config with `readArtifact`-style safe read; register route.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): build feature/layer/requirement tree"
```

---

### Task 7: Agents view

**Files:**
- Create: `console/src/agentsView.ts`, `console/src/routes/agents.ts`, `console/test/agents.test.ts`
- Modify: `console/src/app.ts`

**Interfaces:**
- `export interface AgentView { phase: string; agentId: string; name: string; role: string; status: string; startedAt?: string; finishedAt?: string; currentTask?: string; module?: string; modulesTotal?: number; modulesFinished?: number; skills: string[]; ruleScopes: string[]; outputs: string[]; }`
- `agentsView(config, runDir, status: RunStatus): Promise<{ items: AgentView[] }>`:
  - Parse `<repoRoot>/orchestration/dag/<dag>.yaml` nodes (`id`, `agent`, `outputs`, `fan_out`, `parallel_group`).
  - Parse `<repoRoot>/runtime/profiles/*.agent.yaml`; map `agent.id` → `name`, `role`, `skills.required`, `rules.scopes`, `output`.
  - Status per phase from `status.phases`; `startedAt/finishedAt` if present.
  - `currentTask` = last audit event for that phase with `message`, or last `module_started` module; read events via `logs/audit.jsonl`.
  - For `fan_out: by_module`: `modulesTotal` from `module-plan.json` modules; `modulesFinished` from `module-progress.json` statuses `passed`; `module` = last running module.
  - Missing profile → `name = agentId`, empty skills/scopes.
- Route: `GET /api/runs/:projectId/:runId/agents`.

- [ ] **Step 1: Write the failing test**

Temp run for `first-design` with phases `A6: running`; `module-plan.json` with `order`/`payment`; `module-progress.json` with `order: passed`; an audit event `module_started` for `payment`. Assert 9 items; A6 agent `module-case-designer`, `status:'running'`, `modulesTotal:2`, `modulesFinished:1`, `module:'payment'`; A1 agent has skills from the real profile.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** the DAG/profile readers and view; register route.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add agents view from DAG and profiles"
```

---

### Task 8: Capabilities API

**Files:**
- Create: `console/src/capabilities.ts`, `console/src/routes/capabilities.ts`, `console/test/capabilities.test.ts`
- Modify: `console/src/app.ts`

**Interfaces:**
- `export interface CapabilitiesView { pipelines: { id: string; description: string; phases: { id: string; name: string; agent: string; dependsOn: string[]; gates: string[] }[] }[]; skills: unknown[]; methods: unknown[]; agents: unknown[]; rulesSummary: { total: number; byScope: Record<string, number>; byType: Record<string, number> }; }`
- `capabilitiesView(config): Promise<CapabilitiesView>`:
  - Pipelines from `orchestration/dag/*.yaml`.
  - Skills from `skills/registry.yaml` `skills`.
  - Methods from `methods/catalog.json` `methods`.
  - Agents from `runtime/profiles/*.agent.yaml` (id, name, role, skills).
  - Rules summary from reading `rules/{global,domain,project,user}/*.yaml` (scope/type counts).
- Route: `GET /api/capabilities`.

- [ ] **Step 1: Write the failing test**

Assert two pipelines (`first-design`, `change`); `skills.length === 16`; `methods.length === 42`; `agents.length === 15`; `rulesSummary.byScope.global >= 1`; first-design phases include A1–A9 with agents.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** the capability reader and route.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add capabilities API"
```

---

### Task 9: Rules listing, detail, effective view

**Files:**
- Create: `console/src/rulesStore.ts`, `console/src/routes/rules.ts`, `console/test/rules.test.ts`
- Modify: `console/src/app.ts`

**Interfaces:**
- `export interface RuleView { id: string; name: string; scope: string; type: string; priority: number; category: string; enabled: boolean; version: string; condition: string[]; instruction: string[]; validation: string[]; overrides?: string[]; terms?: string[]; artifactTypes?: string[]; file: string; }`
- `listRules(config): Promise<RuleView[]>` — read `rules/{global,domain,project,user}/*.yaml`; `file` is relative to the repo root; sort by scope order then id; malformed YAML → `HttpError(422,'invalid_rule_file', path)`.
- `getRule(config, id): Promise<RuleView>` — 404 if absent.
- `effectiveRules(config): Promise<{selected: RuleView[]; conflicts: string[]}>` — run `python3 tools/atd/cli.py select-rules --rules-root <repo>/rules --report <tmp>`; parse stdout JSON array; if exit 1, parse report JSON `{conflicts}` and return `selected: []`.
- Routes: `GET /api/rules`, `GET /api/rules/:id`, `GET /api/rules/effective`, `GET /api/rules/conflicts` → `{conflicts: string[]}`.

- [ ] **Step 1: Write the failing test**

List returns QA-CASE-001/QA-COV-001/QA-TRACE-001 with `scope:'global'`, `type:'mandatory'`, `enabled:true`, `file` paths; detail works; missing 404. Effective selected includes the three global rules; on a temp rules root with a conflict fixture (a project rule `overrides: [QA-COV-001]` with same ID? Use a fixture) the endpoint returns conflicts.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** `rulesStore` and routes; use `yaml.parse`; call the tool plane; register.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add rule listing and effective view"
```

---

### Task 10: Rule save with validation and mandatory guard

**Files:**
- Create: `console/src/ruleGuard.ts`, `console/test/rules-save.test.ts`
- Modify: `console/src/rulesStore.ts`, `console/src/routes/rules.ts`

**Interfaces:**
- `export interface RuleSaveRequest { rule: Record<string, unknown>; confirmDowngrade?: boolean; }`
- `saveRule(config, request, rulesRoot?): Promise<{ ok: true; rule: RuleView } | { ok: false; conflicts: string[] }>`
  - `rulesRoot` defaults to `join(config.repoRoot,'rules')`; tests pass a temp rules root while still using the real Python CLI from `config.repoRoot`.
  - Validate `id` with `assertId`, `scope` in `global|domain|project|user`, `type` in `mandatory|default|supplementary|forbidden`, `priority` integer.
  - Determine file path: existing rule file if id exists, else `<repo>/rules/<scope>/<id>.yaml`.
  - Guard (`ruleGuard.ts`): if existing rule is `mandatory`:
    - `rule.enabled === false` → conflict `cannot disable mandatory rule <id>`;
    - `rule.type !== 'mandatory'` and not `confirmDowngrade` → conflict `cannot downgrade mandatory rule <id> without confirmDowngrade`.
  - Copy `<repo>/rules` to a temp dir; write the proposed YAML there; run `select-rules --rules-root <temp> --report <tmp/report.json>`; if exit 1, return `{ok:false, conflicts}` from the report.
  - On success, write the real file atomically (`writeFile` to `file.tmp` then `rename`) using `yaml.stringify` of the raw object (unknown fields preserved).
  - Return the saved `RuleView`.
- `setRuleEnabled(config, id, enabled): Promise<...>` — load the rule, set `enabled`, call `saveRule` (mandatory disable rejected).
- Routes: `POST /api/rules` (body `RuleSaveRequest`; 200 `{ok:true,rule}`, 409 `{ok:false,conflicts}`), `POST /api/rules/:id/enabled` (body `{enabled: boolean}`).

- [ ] **Step 1: Write the failing tests**

Using a temp copy of `rules/` as the repo rules root (inject `repoRoot`? `saveRule` uses `config.repoRoot/rules`; for tests create a temp repo with a `rules/` tree and `tools/atd/cli.py`? The tool plane must run. Better: add `rulesRoot` to `ConsoleConfig`? No. Instead, `saveRule` accepts `rulesRoot` via internal parameter? Define `saveRule(config, request, rulesRoot = join(config.repoRoot,'rules'))`; route uses default; tests pass a temp rules root and use the real CLI via `config.repoRoot`. The temp rules root must be absolute; `select-rules` accepts it. Good.
Tests:
1. Create a temp rules root with `global/QA-CASE-001.yaml`; save a new user rule with an unknown field `x-extra: 'kept'`; assert file written, unknown field present, `select-rules` passes.
2. Mandatory disable: existing global mandatory; `saveRule` with `enabled:false` → `{ok:false}` conflict, file unchanged.
3. Mandatory downgrade without confirm → conflict; with `confirmDowngrade:true` → allowed (write).
4. Scope/dir mismatch: scope `user` with file path under global? The function chooses dir by scope; test invalid id/scope.
5. Lower-scope override of mandatory: temp root with global mandatory + project rule `overrides:[QA-COV-001]`; `select-rules` conflict → save rejected.
6. Atomicity: on validation failure, original file bytes unchanged.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** `ruleGuard.ts`, extend `rulesStore.saveRule`/`setRuleEnabled`, add routes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): save rules with validation and mandatory guard"
```

---

### Task 11: Progress events (JSON + SSE)

**Files:**
- Create: `console/src/eventBus.ts`, `console/src/routes/events.ts`, `console/test/events.test.ts`
- Modify: `console/src/app.ts`

**Interfaces:**
- `export interface RunEvent { timestamp: string; event: string; phase: string; agent?: string; module?: string; status?: string; message?: string; artifact?: string; [key: string]: unknown; }`
- `readEventsAfter(runDir: string, offset: number): Promise<{ events: RunEvent[]; nextOffset: number }>` — read `logs/audit.jsonl` from `offset`; parse complete lines; `nextOffset` at the last consumed newline; malformed lines skipped.
- `export async function* eventStream(runDir: string, signal: AbortSignal, intervalMs = 1000): AsyncGenerator<RunEvent[]>` — yield new events on each tick until aborted.
- `formatSse(events: RunEvent[]): string` — `data: <json>\n\n` per event.
- `readLogs(runDir: string, options?: { phase?: string; limit?: number }): Promise<RunEvent[]>` — last `limit` events (default 200), optional phase filter; malformed lines skipped.
- Routes: `GET /api/runs/:projectId/:runId/events?after=<offset>` → `{events, nextOffset}`; `GET /api/runs/:projectId/:runId/logs?phase=&limit=` → `{events}`; `GET /api/events?projectId=&runId=&token=` → `text/event-stream`, bearer via query token, 1s poll, heartbeat comment every 15s, cleanup on close.

- [ ] **Step 1: Write the failing test**

Write `logs/audit.jsonl` with one event; `readEventsAfter(runDir,0)` returns it and `nextOffset == bytes`; append a second event and read from `nextOffset` returns only the second; malformed line skipped. `readLogs` returns both, filters by `phase`, and respects `limit`. `formatSse` output starts with `data: {` and ends `\n\n`. JSON endpoints via `app.inject` return the events. SSE route: start `app.listen({port:0})`, fetch with token, append an event, read one chunk, abort; assert `content-type: text/event-stream` and payload contains the event. (Use a 30s timeout; abort in `finally`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** `eventBus.ts` and routes; ensure auth hook allows query token only for `/api/events`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd console && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): stream progress events over JSON and SSE"
```

---

### Task 12: Settings, error handling, server entrypoint

**Files:**
- Create: `console/src/routes/settings.ts`, `console/src/main.ts`, `console/test/settings.test.ts`
- Modify: `console/src/app.ts`

**Interfaces:**
- `GET /api/settings` → `{ root, allowedRoots: string[], pythonBin, host, port, tokenSet: boolean }`; never include the token.
- Global 404 handler for unknown `/api/*` → `{error:'not_found', message:'route not found'}`.
- Global error handler maps `HttpError`; unknown errors → 500 `{error:'internal', message:'internal error'}`.
- `main.ts`: `const app = buildServer(loadConfig()); await app.listen({host: config.host, port: config.port});` print `ATD console listening on http://127.0.0.1:<port>`; write no files.

- [ ] **Step 1: Write the failing test**

Assert settings excludes `token` and reports `tokenSet:true`; unknown `/api/nope` with token → 404 shape; a route that throws `HttpError(400,'bad_input','x')` → 400 shape; malformed JSON body to `POST /api/rules` → 400 (Fastify default mapped to the error shape). Ensure settings response does not contain the token string.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd console && npm test`
Expected: FAIL.

- [ ] **Step 3: Implement** settings route, 404/error handling in `app.ts`, and `main.ts`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd console && npm test`
Expected: PASS (all suites).

- [ ] **Step 5: Commit**

```bash
git add console/src console/test
git commit -m "feat(console): add settings, error handling, and server entrypoint"
```

---

## Self-Review Checklist (run before handoff)

- [ ] Spec §6.3 API endpoints each map to a task (runs, artifacts, views, tree, agents, capabilities, rules, events, settings).
- [ ] Review Focus items 1–5 each have tests in the owning tasks.
- [ ] Every view model's field names match between Plan 2 (producer) and the Plan 3 spec/mockups (consumer).
- [ ] No pipeline execution, analysis, or writes outside rule YAML.
- [ ] Node-only; Python is invoked, never reimplemented.
