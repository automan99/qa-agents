# ATD Console Frontend (Plan 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the React console UI for the ATD test-design plugin: a run workspace, artifact views with the feature/layer/requirement tree, a rules library/editor, and guide/assets/settings pages, consuming the Plan 2 backend API.

**Architecture:** A Vite/React/TypeScript app under `console/web/`. A foundation slice establishes the app shell, API client, shared types, shared UI primitives, test infrastructure, and placeholder feature modules. Four feature slices then own disjoint directories (`features/run`, `features/artifacts`, `features/rules`, `features/guide|assets|settings`) and are developed in parallel by separate Orca workers in separate worktrees. The app is read-only except rule edits (which call the Plan 2 API).

**Tech Stack:** React 19, Vite 7, TypeScript 5 strict, Tailwind CSS 4 (`@tailwindcss/vite`), React Router 7, TanStack Query 5, lucide-react, Vitest 3, Testing Library, jsdom, MSW 2.

**Spec:** `docs/superpowers/specs/2026-12-04-atd-console-design.md`

**Plan series:** Plans 1 (instrumentation) and 2 (backend) are merged on `master`. This is Plan 3 (frontend). Plan 4 covers packaging, the `/atd-test-design:console` command, the conversation progress card, and DSH integration.

## Global Constraints

- Node.js `>=20.19` (env has 22.23); npm. Frontend package at `console/web/`.
- TypeScript strict; ESM; relative imports use `.js` specifiers where NodeNext applies to the backend only — the frontend uses Vite resolution without extensions.
- API base is same-origin `/api`; dev server proxies `/api` to `http://127.0.0.1:5174`.
- Auth token: read `?token=` from the URL on first load and persist to `localStorage` key `atd-token`; send `x-atd-token` on every API request; SSE uses `?token=` because EventSource cannot set headers. Never display the token.
- All data comes from the Plan 2 API; the UI never reads files or shells out.
- Feature ownership is strict: a feature worker edits only its own `src/features/<slice>/` directory. Foundation files (`src/app`, `src/api`, `src/ui`, `src/test`, package config) are foundation-only after the foundation slice merges.
- Tests: `npm --prefix console/web test` (Vitest run) must pass. Build: `npm --prefix console/web run build` (tsc + vite build) must pass.
- MSW is used only in tests; production code uses real `fetch`/`EventSource`.
- UI copy is Chinese; statuses use text + color (never color alone); interactive elements are buttons/links with accessible names.
- No CDN assets and no runtime network beyond same-origin `/api`.
- Every feature handles loading, empty, error, and missing-run/artifact states explicitly.

## Review Focus

Failure modes a reasonable user will hit, most likely first:

1. **Missing/expired token** → a visible token prompt/error, never a silent blank page or endless spinner; foundation API client test + run page error test.
2. **API 404/409** (missing run/artifact, rule conflict, mandatory guard) → explicit empty/error/conflict UI with the server message; tests in run pages and rule editor.
3. **Legacy artifacts missing the new optional fields** (`priority`, `coverage_dimensions`, `interface_refs`, hierarchy fields) → render fallbacks without `undefined` crashes; artifact view tests.
4. **SSE disconnect / replayed events** → EventSource reconnect is accepted; React keys are event-derived and duplicates do not crash; activity feed test.
5. **Long IDs / narrow widths** → no horizontal overflow of the shell; tables scroll inside their container; layout smoke test.

## File Structure and Ownership

```
console/web/
  package.json, package-lock.json, tsconfig.json, vite.config.ts, index.html
  src/
    main.tsx, styles.css
    app/           App.tsx, Layout.tsx, Sidebar.tsx, Topbar.tsx, routes.tsx,
                   CommandPalette.tsx, queryClient.ts        (foundation)
    api/           client.ts, types.ts, endpoints.ts, sse.ts (foundation)
    ui/            Button, Badge, Card, Tabs, DataTable, EmptyState,
                   ErrorState, Spinner, Drawer, Toggle, PageHeader, Section
                   (foundation)
    test/          setup.ts, render.tsx, msw.ts               (foundation)
    features/
      run/         (Run worker)
      artifacts/   (Artifacts worker; exports ArtifactsPanel)
      rules/       (Rules worker)
      guide/       (Guide/Assets/Settings worker)
      assets/      (Guide/Assets/Settings worker)
      settings/    (Guide/Assets/Settings worker)
```

Ownership table:

| Slice | Owns | May read |
|---|---|---|
| Foundation | `console/web/{package.json,package-lock.json,tsconfig.json,vite.config.ts,index.html}`, `src/main.tsx`, `src/styles.css`, `src/app/**`, `src/api/**`, `src/ui/**`, `src/test/**`, each `src/features/*/index.tsx` stub | — |
| Run | `src/features/run/**` | `api`, `ui`, `test` |
| Artifacts | `src/features/artifacts/**` | `api`, `ui`, `test` |
| Rules | `src/features/rules/**` | `api`, `ui`, `test` |
| Guide/Assets/Settings | `src/features/guide/**`, `src/features/assets/**`, `src/features/settings/**` | `api`, `ui`, `test` |
| Coordinator | merges; may fix shared files only outside worker slices | all |

Feature stub contracts created by the foundation and preserved by feature workers:

- `src/features/run/index.tsx` exports `RunListPage` and `RunDetailPage` (no props).
- `src/features/artifacts/index.tsx` exports `ArtifactsPanel({ projectId, runId, initialType? })`.
- `src/features/rules/index.tsx` exports `RulesPage` (no props).
- `src/features/guide/index.tsx` exports `GuidePage`.
- `src/features/assets/index.tsx` exports `AgentsCatalogPage`, `SkillsCatalogPage`, `ArtifactLibraryPage`.
- `src/features/settings/index.tsx` exports `SettingsPage`.

## Shared API Contract (foundation; exact)

`src/api/types.ts`:

```ts
export interface RunStatus {
  run_id: string; project_id: string; dag: string; state: string;
  current_phase: string | null; active_phases: string[];
  phases: Record<string, { status: string; started_at?: string; finished_at?: string }>;
  gates: Record<string, string>;
  progress: { total_modules: number; finished_modules: number; running_modules: string[] };
  pending_decisions: { source: string; message: string; id?: string }[];
  last_event_at: string | null;
}
export interface RunListItem { projectId: string; runId: string; dag: string; state: string; currentPhase: string | null; updatedAt: string; }
export interface ArtifactEntry { key: string; file: string; artifactType: string; size: number; modifiedAt: string; artifactId?: string; }
export interface RequirementView { id: string; title: string; description: string; type: string; priority: string; status: string; trustLevel: string; confidence: number; sourceRefs: unknown[]; ambiguities: unknown[]; coveredTestPointIds: string[]; uncovered: boolean; }
export interface StrategyView { strategyId: string; riskLevel: string; objectives: string[]; scope: unknown; testDimensions: string[]; methods: { name: string; rationale: string; risksCovered: unknown[] }[]; coverageTargets: Record<string, unknown>; keyScenarios: string[]; inapplicableMethods: unknown[]; pendingItems: unknown[]; }
export interface TestPointView { id: string; title: string; module: string; category: string; priority?: string; riskLevel?: string; status: string; requirementIds: string[]; ruleIds: string[]; designMethods: string[]; coverageDimensions: string[]; interfaceRefs: unknown[]; expectedSummary?: string; sourceRefs: unknown[]; }
export interface TestCaseView { caseId: string; title: string; module: string; priority: string; testType: string; designMethod: string; preconditions: string[]; testData: unknown[]; steps: string[]; expectedResults: string[]; coverageDimensions: string[]; interfaceRefs: unknown[]; requirementIds: string[]; testPointIds: string[]; riskLevel?: string; version: number; changeStatus: string; status: string; }
export interface TreeNode { id: string; kind: 'feature' | 'layer' | 'sub_feature' | 'requirement' | 'unassigned'; label: string; count: number; riskLevel?: string; children: TreeNode[]; leaves: { id: string; title: string; priority?: string; riskLevel?: string }[]; }
export interface AgentView { phase: string; agentId: string; name: string; role: string; status: string; startedAt?: string; finishedAt?: string; currentTask?: string; module?: string; modulesTotal?: number; modulesFinished?: number; skills: string[]; ruleScopes: string[]; outputs: string[]; }
export interface CapabilitiesView { pipelines: { id: string; description: string; phases: { id: string; name: string; agent: string; dependsOn: string[]; gates: string[] }[] }[]; skills: unknown[]; methods: unknown[]; agents: unknown[]; rulesSummary: { total: number; byScope: Record<string, number>; byType: Record<string, number> }; }
export interface RuleView { id: string; name: string; scope: string; type: string; priority: number; category: string; enabled: boolean; version: string; condition: string[]; instruction: string[]; validation: string[]; overrides?: string[]; terms?: string[]; artifactTypes?: string[]; file: string; }
export interface RuleSaveRequest { rule: Record<string, unknown>; confirmDowngrade?: boolean; }
export type RuleSaveResult =
  | { ok: true; rule: RuleView }
  | { ok: false; conflicts: string[] };
export interface SettingsView { root: string; allowedRoots: string[]; pythonBin: string; host: string; port: number; tokenSet: boolean; }
export interface RunEvent { timestamp: string; event: string; phase: string; agent?: string; module?: string; status?: string; message?: string; artifact?: string; [key: string]: unknown; }
export interface TreeResponse { kind: 'tree'; type: 'test_points' | 'test_cases'; roots: TreeNode[]; }
```

`src/api/client.ts` signature:

```ts
export class ApiError extends Error { status: number; code: string; }
export function getToken(): string;              // URL ?token= -> localStorage -> VITE_ATD_CONSOLE_TOKEN -> ''
export async function apiGet<T>(path: string): Promise<T>;
export async function apiPost<T>(path: string, body: unknown): Promise<T>;
```

All endpoints throw `ApiError` with the server's `{error,message}` when non-2xx.

`src/api/endpoints.ts`:

```ts
getProjects(): Promise<{ items: string[] }>
getRuns(): Promise<{ items: RunListItem[] }>
getRun(projectId: string, runId: string): Promise<RunStatus & { runDir: string }>
getAgents(projectId, runId): Promise<{ items: AgentView[] }>
getArtifacts(projectId, runId): Promise<{ items: ArtifactEntry[] }>
getArtifact<T>(projectId, runId, key): Promise<{ key: string; artifactType: string; data: T }>
getRequirements(projectId, runId): Promise<{ kind: 'requirements'; items: RequirementView[] }>
getStrategy(projectId, runId): Promise<{ kind: 'strategy'; strategy: StrategyView }>
getTestPoints(projectId, runId): Promise<{ kind: 'test_points'; items: TestPointView[] }>
getTestCases(projectId, runId): Promise<{ kind: 'test_cases'; items: TestCaseView[] }>
getTree(projectId, runId, type: 'test_points' | 'test_cases'): Promise<TreeResponse>
getEvents(projectId, runId, after?: number): Promise<{ events: RunEvent[]; nextOffset: number }>
getLogs(projectId, runId, options?: { phase?: string; limit?: number }): Promise<{ events: RunEvent[] }>
getCapabilities(): Promise<CapabilitiesView>
getRules(): Promise<{ items: RuleView[] }>
getRule(id: string): Promise<RuleView>
getEffectiveRules(): Promise<{ selected: RuleView[]; conflicts: string[] }>
getRuleConflicts(): Promise<{ conflicts: string[] }>
saveRule(request: RuleSaveRequest): Promise<RuleSaveResult>
setRuleEnabled(id: string, enabled: boolean): Promise<RuleSaveResult>
getSettings(): Promise<SettingsView>
```

`src/api/sse.ts`:

```ts
export function openEventStream(projectId: string, runId: string, onEvent: (event: RunEvent) => void): EventSource;
```

## Execution Model (parallel Orca workers)

1. **Foundation worker** (one worker, new-top-level worktree `plan3-foundation` from `master`):
   tasks F1–F4 below; when green, coordinator reviews, runs full web tests + build, merges to `master`.
2. **Four feature workers** in parallel, each in its own new-top-level worktree from the updated `master`:
   - `plan3-run`, `plan3-artifacts`, `plan3-rules`, `plan3-guide`.
   - Each worker's spec is its slice section (Tasks A/B/C/D) plus the ownership table and shared API contract. A worker must not edit foundation files or another slice.
3. Coordinator reviews each branch (tests + build + diff against ownership), merges in any order (slices are disjoint), then runs the full web suite and build on merged `master`.
4. Foundation must create every feature stub with the exact exports above, so feature worktrees compile before their slice is implemented.

---

# Foundation Slice (worker `plan3-foundation`)

### Task F1: Scaffold Vite/React/TS/Tailwind/Vitest

**Files:** create `console/web/package.json`, `console/web/tsconfig.json`, `console/web/vite.config.ts`, `console/web/index.html`, `console/web/src/main.tsx`, `console/web/src/styles.css`, `console/web/src/app/App.tsx`, `console/web/src/test/setup.ts`; modify root `.gitignore` to add `console/web/node_modules/`, `console/web/dist/`.

**Interfaces:** `App` renders the shell; `main.tsx` mounts it with `QueryClientProvider` and `BrowserRouter`.

- [ ] **Step 1: Scaffold and install**

`package.json` scripts: `dev: vite`, `build: tsc -b && vite build`, `test: vitest run`, `test:watch: vitest`. Deps: `react@^19.1.0`, `react-dom@^19.1.0`, `react-router-dom@^7.6.0`, `@tanstack/react-query@^5.80.0`, `lucide-react@^0.500.0`. Dev deps: `vite@^7.0.0`, `@vitejs/plugin-react@^4.6.0`, `typescript@^5.7.0`, `tailwindcss@^4.1.0`, `@tailwindcss/vite@^4.1.0`, `vitest@^3.2.0`, `jsdom@^26.0.0`, `@testing-library/react@^16.3.0`, `@testing-library/jest-dom@^6.6.0`, `msw@^2.10.0`, `@types/react@^19`, `@types/react-dom@^19`.

`vite.config.ts`: `plugins: [react(), tailwindcss()]`; `server.proxy['/api'] = { target: 'http://127.0.0.1:5174', changeOrigin: true }`; `test: { environment: 'jsdom', setupFiles: ['src/test/setup.ts'], globals: true }`.

`styles.css`: `@import "tailwindcss";` plus CSS variables for status/risk colors and light/dark tokens.

Run `npm --prefix console/web install`. Expected: lockfile created.

- [ ] **Step 2: Failing test**

`src/test/setup.ts` imports `@testing-library/jest-dom/vitest`.
`src/app/App.test.tsx`: render `<App />` inside MemoryRouter and QueryClient; assert the sidebar contains `指引`, `运行`, `资产`, `设置`.

- [ ] **Step 3: Run test, expects failure** — `npm --prefix console/web test`; FAIL because App missing.

- [ ] **Step 4: Implement** minimal `App` (shell heading + nav placeholders), `main.tsx`, mount styles.

- [ ] **Step 5: Test passes; commit** `feat(web): scaffold Vite React console`.

### Task F2: API client, types, token, SSE

**Files:** create `console/web/src/api/types.ts`, `client.ts`, `endpoints.ts`, `sse.ts`, `console/web/src/api/client.test.ts`.

**Interfaces:** the exact types and functions listed in “Shared API Contract”.

- [ ] **Step 1: Failing test (MSW)**

`client.test.ts`: set `localStorage` token `t1`; `server.use(http.get('/api/runs', ({request}) => { assert.equal(request.headers.get('x-atd-token'),'t1'); return HttpResponse.json({items:[]}); }))`; `await getRuns()` resolves `{items:[]}`. A 404 `{error:'run_not_found',message:'x'}` rejects with `ApiError.status===404` and `.code==='run_not_found'`. `?token=t2` in `window.location` persists to localStorage before requests. `openEventStream('P','R',fn)` builds URL `/api/events?projectId=P&runId=R&token=<encoded>` (spy on global EventSource constructor).

- [ ] **Step 2: Run fail.**

- [ ] **Step 3: Implement** `client.ts` (token resolution, `apiGet`, `apiPost`, `ApiError`), `types.ts`, `endpoints.ts` with every function above, `sse.ts`.

- [ ] **Step 4: Pass; commit** `feat(web): add API client and shared types`.

### Task F3: App shell, sidebar, routes, feature stubs, command palette

**Files:** create `src/app/Layout.tsx`, `Sidebar.tsx`, `Topbar.tsx`, `routes.tsx`, `CommandPalette.tsx`, `queryClient.ts`, and stubs `src/features/{run,artifacts,rules,guide,assets,settings}/index.tsx`; modify `App.tsx`; test `src/app/routes.test.tsx`.

**Interfaces:**
- `routes.tsx` uses `Routes`:
  - `/` → `GuidePage`
  - `/runs` → `RunListPage`
  - `/runs/:projectId/:runId/*` → `RunDetailPage`
  - `/artifacts` → `ArtifactLibraryPage`
  - `/agents` → `AgentsCatalogPage`
  - `/skills` → `SkillsCatalogPage`
  - `/rules` → `RulesPage`
  - `/settings` → `SettingsPage`
  - `*` → not-found page.
- Sidebar groups: **概览** (`/` 指引), **运行** (`/runs`), **资产** (`/artifacts`, `/agents`, `/skills`, `/rules`), **设置** bottom.
- `CommandPalette`: Meta/Ctrl+K opens; filters static route entries; Enter navigates.
- Stubs render `EmptyState` “尚未实现” with correct export names; `ArtifactsPanel` stub renders `<EmptyState title="产物视图尚未接入" />`.

- [ ] **Step 1: Failing test** — render at `/runs` and assert “运行” nav is active and a stub heading appears; navigate via sidebar link to `/rules`; open palette with `{Meta>}k` and assert route entries; assert `ArtifactsPanel` stub export exists via a smoke import.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** shell/layout/sidebar/topbar/routes/palette/stubs.
- [ ] **Step 4: Pass; commit** `feat(web): add app shell and feature stubs`.

### Task F4: Shared UI primitives and test render helper

**Files:** create `src/ui/{Button,Badge,Card,Tabs,DataTable,EmptyState,ErrorState,Spinner,Drawer,Toggle,PageHeader,Section}.tsx`, `src/test/render.tsx`, `src/test/msw.ts`; tests `src/ui/ui.test.tsx`.

**Interfaces:**
- `Button({variant?: 'primary'|'secondary'|'ghost'; size?: 'sm'|'md'; ...ButtonHTMLAttributes})`
- `Badge({tone?: 'neutral'|'success'|'warning'|'danger'|'accent'; children})`
- `Card({title?: ReactNode; actions?: ReactNode; children})`
- `Tabs({tabs: {id:string;label:string}[]; value:string; onChange:(id:string)=>void})`
- `DataTable<T>({columns:{key:string;header:ReactNode;render?:(row:T)=>ReactNode}[]; rows:T[]; getKey:(row:T)=>string; empty?:ReactNode})`
- `EmptyState({title:string; description?:string; action?:ReactNode})`
- `ErrorState({message:string; retry?:()=>void})`
- `Drawer({open:boolean; onClose:()=>void; title:ReactNode; children})`
- `Toggle({checked:boolean; onChange:(v:boolean)=>void; disabled?:boolean; label?:string})`
- `renderWithProviders(ui, {route?:string})` wraps MemoryRouter + QueryClientProvider (`retry:false`).
- `src/test/msw.ts` exports a shared `server` (`setupServer()`) with `start/stop` in setup.

- [ ] **Step 1: Failing tests** — Button fires onClick; Tabs calls onChange; DataTable renders rows and empty state; Drawer closes via Escape/backdrop; Toggle respects disabled; render helper renders a query-backed component at a route.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** primitives with accessible roles (`button`, `tab`, `dialog`, `switch`) and Tailwind tokens.
- [ ] **Step 4: Pass; commit** `feat(web): add shared UI primitives`.

---

# Slice A — Run Workspace (worker `plan3-run`)

Owns `console/web/src/features/run/**`. Imports only `src/api`, `src/ui`, `src/test`, and `ArtifactsPanel` from `../artifacts`.

### Task A1: Run list and run detail shell

**Files:** create `features/run/{index.tsx,RunListPage.tsx,RunDetailPage.tsx}`; tests `features/run/run.test.tsx`.

**Interfaces:** `RunListPage` uses `getRuns`; `RunDetailPage` uses `useParams` (`projectId`, `runId`), `getRun`, and renders header (run id, dag, state badge, updated time), tabs `阶段/代理/产物/日志` via nested routes under the current path, and an `ArtifactsPanel` in the artifacts tab.

- [ ] **Step 1: Failing tests** — MSW returns two runs; list shows run IDs and status; clicking navigates to `/runs/P1/RUN-1`; detail shows `current_phase` and all four tab buttons; missing run (404) renders `ErrorState` with the server message; empty list renders `EmptyState`; new-run CTA is present.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add run list and run detail shell`.

### Task A2: Stage timeline, gates, current phase, decisions

**Files:** `features/run/{StageTimeline.tsx,GateStrip.tsx,CurrentPhaseCard.tsx,PendingDecisions.tsx,RunStageView.tsx}`; tests `features/run/stage.test.tsx`.

**Interfaces:** `RunStageView({ status: RunStatus })` renders the A1–A9 timeline (or C-phases for change runs), gates row, current phase card (phase, agent name when known, module progress `finished/total`, last event time), pending decisions list with source + message.

- [ ] **Step 1: Failing tests** — status fixture with A1 passed, A5 running, gates G1 pass/G3 running; assert circles/status text, `G3 进行中`, current phase `A5`, module `3/8`, decisions rendered; legacy status with no current phase renders “无活动阶段”; risk/status has text labels.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add stage timeline and decisions`.

### Task A3: Agents board, logs, SSE activity

**Files:** `features/run/{AgentsBoard.tsx,AgentDrawer.tsx,RunAgentsView.tsx,RunLogsView.tsx,useRunEvents.ts}`; tests `features/run/agents.test.tsx`, `features/run/logs.test.tsx`.

**Interfaces:** `RunAgentsView({ projectId, runId })` uses `getAgents`; cards show phase/agent/status/current task/module progress; clicking opens `AgentDrawer` with skills, rule scopes, outputs. `RunLogsView` uses `getLogs` and `useRunEvents(projectId, runId)`; `useRunEvents` wraps `openEventStream`, prepends events, and ignores duplicate `(timestamp,event,phase,module,message)` keys.

- [ ] **Step 1: Failing tests** — agents fixture with 9 items and A6 modules `1/2`; assert card content and drawer; logs fixture renders lines; mocked EventSource emits two events (one duplicate) and the feed shows unique lines; error/empty states.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add agents board and live logs`.

---

# Slice B — Artifacts (worker `plan3-artifacts`)

Owns `console/web/src/features/artifacts/**`.

### Task B1: Panel shell, requirements, strategy

**Files:** `features/artifacts/{index.tsx,ArtifactsPanel.tsx,RequirementsView.tsx,StrategyView.tsx,RawJsonToggle.tsx}`; tests `features/artifacts/requirements.test.tsx`.

**Interfaces:** `ArtifactsPanel({ projectId, runId, initialType? })` renders a left type rail (需求/业务规则/策略/测试点/测试用例/风险/评审 from `getArtifacts`), a main view with 阅读/JSON toggle, and the chosen renderer. `RawJsonToggle` calls `getArtifact` and renders `<pre>` with the raw JSON on JSON mode.

- [ ] **Step 1: Failing tests** — artifact list fixture; requirements fixture (legacy without hierarchy fields) renders title/priority/coverage chips and `uncovered`; strategy renders objectives/methods/risk; JSON toggle shows the raw payload; missing artifact shows `ErrorState`.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add artifact panel with requirement and strategy views`.

### Task B2: Test points and test cases

**Files:** `features/artifacts/{TestPointsView.tsx,TestCasesView.tsx,ArtifactFilters.tsx}`; tests `features/artifacts/points-cases.test.tsx`.

**Interfaces:** `TestPointsView` renders a table with columns ID, 测试点, 优先级, 覆盖维度, 关联接口, 预期结果摘要, 风险; filter chips for category/risk; clicking a row opens a detail drawer. `TestCasesView` renders cards with priority, coverage, interface, expected summary, steps, and traceability chips.

- [ ] **Step 1: Failing tests** — points fixture including one legacy point (optional fields absent → `—`); filter by category hides rows; case fixture shows expected results and `R-07 → TP-1` trace; empty state.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add test point and case views`.

### Task B3: Hierarchy tree and filtering

**Files:** `features/artifacts/{TreeView.tsx,useTree.ts}`; tests `features/artifacts/tree.test.tsx`.

**Interfaces:** `useTree(projectId, runId, type)` calls `getTree`; `TreeView` renders nested features/layers/sub-features/requirements with counts and risk badges, expand/collapse, and selecting a node filters the sibling table/cards to its leaves.

- [ ] **Step 1: Failing tests** — tree fixture with 订单/系统/超时取消/REQ-1 and two leaves; assert nesting and counts; collapse hides children; selecting the layer filters; small requirement with no sub-feature renders directly under the layer.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add artifact hierarchy tree`.

---

# Slice C — Rules (worker `plan3-rules`)

Owns `console/web/src/features/rules/**`.

### Task C1: Rules library, effective view, conflicts

**Files:** `features/rules/{index.tsx,RulesLibrary.tsx,EffectiveRulesView.tsx,ConflictsView.tsx}`; tests `features/rules/library.test.tsx`.

**Interfaces:** `RulesPage` has tabs 规则库 / 生效视图 / 冲突与告警. Library uses `getRules` with scope segmented filters, type/category/enabled filters, search, and a table (ID, 名称, 范围, 类型, 优先级, 状态, 文件). Effective uses `getEffectiveRules`; conflicts uses `getRuleConflicts`.

- [ ] **Step 1: Failing tests** — rules fixture; scope filter and search; effective fixture shows selected and conflicts; conflict tab shows strings; empty/error states.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add rules library and effective view`.

### Task C2: Rule editor drawer (form ↔ YAML), save, guard messaging

**Files:** `features/rules/{RuleEditorDrawer.tsx,RuleForm.tsx,RuleYaml.tsx,ruleDraft.ts}`; tests `features/rules/editor.test.tsx`.

**Interfaces:** `RuleEditorDrawer({ mode:'edit'|'new'; rule?: RuleView; onSaved })` builds a draft object (raw fields preserved, including unknown keys), form fields for id/name/scope/type/priority/category/enabled, chips for condition/instruction/validation, and a YAML textarea; save calls `saveRule`. A 409 result renders the conflicts list; mandatory disable/downgrade shows the server conflict (no client bypass). New rule button opens mode `new` with scope default `user`.

- [ ] **Step 1: Failing tests** — edit fixture loads values; toggling YAML shows `id:`; save success updates list; 409 response shows conflict text and keeps the drawer open; disabling a mandatory rule sends `enabled:false` and shows the returned conflict; unknown field survives form→YAML round-trip.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add rule editor with conflict handling`.

---

# Slice D — Guide, Assets, Settings (worker `plan3-guide`)

Owns `console/web/src/features/{guide,assets,settings}/**`.

### Task D1: Guide page (pipelines, flow, summary links)

**Files:** `features/guide/{index.tsx,GuidePage.tsx,PipelineCard.tsx,FlowDiagram.tsx}`; tests `features/guide/guide.test.tsx`.

**Interfaces:** `GuidePage` uses `getCapabilities`; renders two pipeline cards (first-design/change) with input/output/phase counts, a horizontal flow of pipeline phases with gates and agents, and summary links to `/agents`, `/skills`, `/rules`.

- [ ] **Step 1: Failing tests** — capabilities fixture with two pipelines; assert pipeline names, A1–A9 node labels, gate badges, and links; empty capabilities renders `EmptyState`.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add guide page`.

### Task D2: Agents/Skills catalogs and artifact library

**Files:** `features/assets/{index.tsx,AgentsCatalogPage.tsx,SkillsCatalogPage.tsx,ArtifactLibraryPage.tsx}`; tests `features/assets/assets.test.tsx`.

**Interfaces:** Agents page lists id/name/role/skills from `getCapabilities().agents`; Skills page lists skills with category/phase/description and methods count; `ArtifactLibraryPage` uses `getRuns` and lets the user pick a run, linking to `/runs/:projectId/:runId/artifacts`.

- [ ] **Step 1: Failing tests** — catalog fixtures; agents/skills lists; library shows runs and navigates to the run artifacts route; empty state.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add asset catalogs and artifact library`.

### Task D3: Settings page

**Files:** `features/settings/{index.tsx,SettingsPage.tsx}`; tests `features/settings/settings.test.tsx`.

**Interfaces:** `SettingsPage` uses `getSettings`; shows root, allowed roots, python binary, host/port, token status text (“已配置”/“未配置”); never renders the token value.

- [ ] **Step 1: Failing tests** — settings fixture; assert values and `已配置`; assert the token string is not in the document; error state.
- [ ] **Step 2–5:** implement, pass, commit `feat(web): add settings page`.

---

## Cross-Slice Acceptance (coordinator, after merges)

- `npm --prefix console/web test` passes on merged `master`.
- `npm --prefix console/web run build` passes.
- Manual smoke with the Plan 2 backend on `127.0.0.1:5174`: open `/`, `/runs`, a run workspace with all four tabs, a rules edit round-trip, and `/settings`; no console errors; token from `?token=` works and is not rendered.
- Ownership check: `git diff --name-only master..plan3-<slice>` touches only that slice directory (plus its tests).
- SSE: append an event to a run's `logs/audit.jsonl`; the activity feed updates without a reload; no duplicate keys.

## Self-Review Checklist

- [ ] Spec §7 pages map to slices: run workspace (A), artifacts/tree (B), rules (C), guide/assets/settings (D).
- [ ] Review Focus items 1–5 each have a test in the owning slice.
- [ ] All API functions used by feature slices exist in the shared contract.
- [ ] Foundation stubs export exactly the names feature slices consume.
- [ ] No feature slice edits foundation files or another slice.
- [ ] No UI reads files, shells out, or stores the token in rendered output.
