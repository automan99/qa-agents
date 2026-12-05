# ATD Console Packaging & Integration (Plan 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the console with the plugin: a self-contained built server + static frontend, a `/atd-test-design:console` command that starts it and writes `.atd/console.json`, a conversation progress card, and DSH progress wiring.

**Architecture:** `build.py` builds the Plan 2 backend into a single esbuild bundle and the Plan 3 frontend into static assets, then copies both into `dist/claude-code/console/` and `dist/dsh/console/`. The bundled server serves the static frontend on `127.0.0.1`, writes a 0600 `.atd/console.json` instance file, and supports `--root/--port/--token/--web-root`. A new `run-card` CLI renders the compact conversation card from `run-status` + `console.json`. Claude Code commands and DSH workflows call the progress commands.

**Tech Stack:** Python 3.11 tool plane, Node 20+ (esbuild bundle, Fastify static), existing Plan 2 backend, Plan 3 React build, Claude Code command markdown, DSH tools/workflows.

**Spec:** `docs/superpowers/specs/2026-12-04-atd-console-design.md`

**Plan series:** Plans 1–3 are merged on `master` (progress instrumentation, backend, frontend). This is Plan 4 (packaging/integration), the last plan.

## Global Constraints

- Node.js `>=20`; the built server is a single ESM bundle with no `node_modules` in `dist`.
- Console binds `127.0.0.1` only; token auth stays as in Plan 2; static frontend is same-origin.
- `.atd/console.json` is written with mode `0600` and contains `{port, token, pid, started_at}`; it is removed on graceful exit when the `pid` matches.
- The console never executes pipelines and never edits artifacts; rule writes remain the only mutation.
- `build.py` must keep working for Python-only assets; it requires Node for the console step and runs `npm ci` only when `node_modules` is absent.
- Claude Code commands remain instructions (markdown), not executables; every shell snippet is copy-pasteable.
- DSH v1 gets progress tools/workflow calls but no conversation card (design §7.9).
- Tests: Python unittest for tool-plane/packaging; Node tests for backend/instance; web Vitest for any frontend change (none expected).
- No CDN or runtime network beyond same-origin `/api`.

## Review Focus

Failure modes a reasonable user will hit, most likely first:

1. **Built server cannot find web assets or serves API paths as HTML** → `/api/*` stays JSON, static files and SPA fallback work; tests in Task 1/6.
2. **`.atd/console.json` leaks the token or has broad permissions** → mode 0600, token never rendered in settings/logs, stale file removed only when pid matches; tests in Task 2.
3. **Port 0 / custom root / existing instance** → actual port written to the file, stale instance detected, second start does not silently overwrite a live pid; tests in Task 2/6.
4. **Card shows stale or fabricated progress** → card is built from `run-status` only; no event/agent invention; tests in Task 3.
5. **Packaging build fails in a clean checkout** → `npm ci` used only when needed, esbuild bundle starts, dist layout matches runtime defaults; tests in Task 4/6.

## File Structure

```
build.py                                  modify: console build + copy
packaging/claude-code/commands/console.md create: start/stop console
packaging/claude-code/commands/design.md  modify: run-card after gates/final
packaging/claude-code/commands/change.md  modify: run-card after C-G4/final
packaging/dsh/lib/tools.js                modify: emit-event/update-module/run-status/run-card
packaging/dsh/workflows/design.workflow.js modify: phase running + module progress
packaging/dsh/workflows/change.workflow.js modify: C-phase running + module progress
tools/atd/card.py                         create: card builder + markdown
tools/atd/cli.py                          modify: run-card subcommand
tools/atd/tool_contract.json              modify: atd.run_card
versions.lock                             modify: tool_contract_version 1.9
tools/atd/tests/test_card.py              create
tools/atd/tests/test_console_packaging.py create (E2E build + server)
tools/atd/tests/test_build.py             modify: console assets in dist
tools/atd/tests/test_dsh_bundle.py        modify: new tool names
tools/atd/tests/test_content_assets.py    modify: console command/card wiring
console/package.json                      modify: esbuild + @fastify/static, build script
console/src/config.ts                     modify: webRoot
console/src/app.ts                        modify: static serving + SPA fallback
console/src/args.ts                       create: CLI arg parsing
console/src/instance.ts                   create: console.json read/write/remove
console/src/main.ts                       modify: args, actual port, instance file, signals
console/test/{args,instance,static}.test.ts create
README.md                                 modify: console run/build section
```

---

### Task 1: Static frontend serving

**Files:**
- Modify: `console/package.json` (add `@fastify/static`), `console/src/config.ts`, `console/src/app.ts`
- Test: `console/test/static.test.ts`

**Interfaces:**
- `ConsoleConfig` gains `webRoot: string`, default `join(repoRoot, 'console/web/dist')`; `loadConfig` accepts an override.
- `buildServer(config)` registers `@fastify/static` with `root: config.webRoot`, `prefix: '/'`, `wildcard: false`, and a not-found handler:
  - non-GET or `/api/*` → JSON `{error:'not_found',message:'route not found'}`
  - GET `/` → `index.html`
  - GET other non-API paths → `index.html` (SPA fallback) if it exists, else JSON 404.

- [ ] **Step 1: Failing test** — temp `webRoot` with `index.html`, `assets/app.js`; `GET /` returns HTML, `GET /assets/app.js` returns JS, `GET /runs/P1/RUN-1` returns index HTML, `GET /api/nope` returns JSON 404 with `error:'not_found'`.
- [ ] **Step 2: Run fail** (`npm --prefix console test`).
- [ ] **Step 3: Implement** config `webRoot`, `@fastify/static` registration, fallback handler. Register static after API routes so API matching wins. Scope the auth hook to `/api/*` (health exempt) so the initial document and static assets load without a token.
- [ ] **Step 4: Pass; commit** `feat(console): serve built frontend with SPA fallback`.

---

### Task 2: Instance file, CLI args, single-file bundle

**Files:**
- Create: `console/src/args.ts`, `console/src/instance.ts`, `console/test/args.test.ts`, `console/test/instance.test.ts`
- Modify: `console/src/main.ts`, `console/package.json`
- Test: Node unit tests via `node --import tsx --test test/*.test.ts`

**Interfaces:**
- `parseArgs(argv: string[]): { root?: string; port?: number; token?: string; webRoot?: string; writeInstance: boolean }`
  - accepts `--root`, `--port`, `--token`, `--web-root`, `--no-instance`; unknown flag throws.
- `export interface ConsoleInstance { port: number; token: string; pid: number; started_at: string; }`
- `writeInstanceFile(root: string, info: ConsoleInstance): Promise<void>` — writes `<root>/console.json` with `mode: 0o600`, JSON newline.
- `readInstanceFile(root: string): Promise<ConsoleInstance | null>` — missing/malformed → `null`.
- `removeInstanceFile(root: string, pid: number): Promise<void>` — only removes when the stored `pid === pid`.
- `main.ts`: `loadConfig({ root: args.root, port: args.port, token: args.token, webRoot: args.webRoot })`; listen with `host: config.host, port: config.port` (undefined port → 5174 default; tests pass `--port 0` for an ephemeral port). After listen, read `app.server.address()` port, write the instance file unless `--no-instance`, print `ATD console listening on http://127.0.0.1:<port>/?token=<token>`. On SIGINT/SIGTERM, remove the instance file (pid match), `app.close()`, exit.
- `package.json`:
  - deps add `@fastify/static@^8.0.0`
  - devDeps add `esbuild@^0.25.0`
  - `build`: `npm run typecheck && esbuild src/main.ts --bundle --platform=node --format=esm --target=node20 --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" --outfile=dist/main.js`
  - `typecheck`: `tsc --noEmit -p tsconfig.json`
  - `test` unchanged.

- [ ] **Step 1: Failing tests** — `parseArgs` values/unknown flag; `writeInstanceFile` creates mode 0600 and round-trips; `removeInstanceFile` ignores a different pid and removes the matching one; malformed file reads `null`.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** args/instance/main/build script; install deps.
- [ ] **Step 4: Pass; run `npm --prefix console run build`; commit** `feat(console): add instance file and bundled entrypoint`.

---

### Task 3: `run-card` CLI

**Files:**
- Create: `tools/atd/card.py`, `tools/atd/tests/test_card.py`
- Modify: `tools/atd/cli.py`, `tools/atd/tool_contract.json`, `versions.lock`, `tools/atd/tests/test_versions.py`

**Interfaces:**
- `build_run_card(run_dir: Path, console_info: dict | None = None) -> dict` with keys:
  `{run_id, project_id, dag, phase, modules_finished, modules_total, pending_decisions, gates, console_url}`.
  - `phase` from `build_run_status(...)['current_phase']` (or `None`).
  - `gates` = a dict using a local `GATE_PHASES` map in `card.py` (do not import from `cli.py`, to avoid a cycle): G1→A1, G2→A3, G3→A5, G4→A8, G5→A9, C-G1→C2, C-G4→C6. A gate is `running` when absent but its phase status is `running`; otherwise the recorded gate status or `pending`.
  - `console_url` = `http://127.0.0.1:<port>/runs/<project_id>/<run_id>?token=<token>` when `console_info` has port/token; else `None`.
- `render_run_card(card: dict) -> str`:
```
**<run_id> · <phase or 无活动阶段>** — 模块 <f>/<t>，待决策 <n>
<gate line>
控制台：<console_url>（或运行 `/atd-test-design:console`）
```
  - Gate line: first-design shows `G1 … G5`; change runs (`dag === 'change'`) show `C-G1 … C-G4`.
  - gate symbols: pass `✓`, fail `✗`, running `进行中`, pending `待定`.
  - Without a URL: `控制台未启动，运行 \`/atd-test-design:console\` 打开。`
- `load_console_info(run_dir: Path) -> dict | null` — reads `<root>/console.json` where root = `run_dir.parents[3]` (`.atd/projects/<p>/runs/<r>`); malformed → null.
- CLI: `run-card --run-dir <run> [--json]`; default prints markdown, `--json` prints the card object.
- Tool contract: add `atd.run_card` → `run-card`, inputs `[run_dir]`, outputs `[run_card]`; bump `contract_version` and `versions.lock.tool_contract_version` to `1.9`.

- [ ] **Step 1: Failing tests** — fixture run with A5 running, gates G1/G2 pass, module plan/progress 3/8, one decision event; card fields and markdown exact; gate symbol mapping; console.json absent → no URL; console.json present → URL includes project/run/token; malformed console.json → no URL.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** card.py, CLI, contract/version.
- [ ] **Step 4: Pass; commit** `feat: add conversation progress card command`.

---

### Task 4: Build packaging

**Files:**
- Modify: `build.py`, `packaging/claude-code/commands/console.md` (create), `tools/atd/tests/test_build.py`
- Modify: `packaging/dsh/package.json` (`files` add `console`), `README.md`

**Interfaces:**
- `build_console(repo_root: Path) -> Path`:
  - ensure `console/node_modules` and `console/web/node_modules`; run `npm ci` only when missing
  - run `npm --prefix console run build` and `npm --prefix console/web run build`
  - return `repo_root / 'console'`
- `copy_console(repo_root: Path, target: Path) -> None`:
  - calls `build_console(repo_root)` first
  - `target/console/main.js` from `console/dist/main.js`
  - `target/console/web/dist/` from `console/web/dist/`
  - `target/console/package.json` (metadata only)
- `build_claude_code` and `build_dsh` call `copy_console(repo_root, target)`.
- `packaging/claude-code/commands/console.md` frontmatter:
  `description: 启动 ATD 本地控制台`; `argument-hint: [--stop] [--port N]`.
  Instructions:
  - `--stop`: read `.atd/console.json`; if pid alive `kill <pid>`; remove the file; print stopped.
  - else if `.atd/console.json` exists with a live pid: print its URL and exit.
  - else: `mkdir -p .atd; nohup node "${CLAUDE_PLUGIN_ROOT}/console/main.js" --root "$PWD/.atd" > .atd/console.log 2>&1 &`, wait up to 5s for `.atd/console.json`, print `http://127.0.0.1:<port>/?token=<token>`.
  - Never run the pipeline; this command only starts/stops the console.

- [ ] **Step 1: Failing test** — build `claude-code` and `dsh`; assert `dist/claude-code/console/main.js`, `dist/claude-code/console/web/dist/index.html`, `dist/claude-code/commands/console.md`, `dist/dsh/console/main.js`; package manifest includes `console` in DSH `files`.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** build.py helpers, command file, DSH package `files`, README console section.
- [ ] **Step 4: Pass; commit** `build: package console bundle and command`.

---

### Task 5: Card and progress wiring (Claude Code + DSH)

**Files:**
- Modify: `packaging/claude-code/commands/design.md`, `change.md`, `packaging/dsh/lib/tools.js`, `packaging/dsh/workflows/design.workflow.js`, `packaging/dsh/workflows/change.workflow.js`, `tools/atd/tests/test_content_assets.py`, `tools/atd/tests/test_dsh_bundle.py`

**Interfaces:**
- Claude Code design.md: after each `check-gate` (G1–G5) and in the final report, run:
  `python3 "${CLAUDE_PLUGIN_ROOT}/tools/atd/cli.py" run-card --run-dir "<run_dir>"`.
- change.md: after `check-gate C-G4` and in the final report, same.
- DSH `TOOL_SPECS` add:
  - `atd_emit_event` (run_dir, event, phase, agent?, module?, status?, message?, artifact?)
  - `atd_update_module` (run_dir, phase, module, status, agent?)
  - `atd_run_status` (run_dir → `run-status --json`)
  - `atd_run_card` (run_dir → `run-card`)
- DSH design workflow: A1/A3/A5/A6/A7/A8/A9 prompts call `atd_update_phase --status running --agent <agent>` before work; A2/A4 use running+passed; A6 module prompts call `atd_update_module running`/`passed` with the module name. Change workflow: C1–C7 running/passed, C5 module progress.

- [ ] **Step 1: Failing tests** — content asset test asserts `run-card` in both commands and `console.md` references `console/main.js`/`console.json`; DSH test asserts the four new tool names and workflow strings `atd_update_phase --phase A1 --status running`, `atd_update_module --phase A6`, `atd_update_phase --phase C5 --status running`.
- [ ] **Step 2: Run fail.**
- [ ] **Step 3: Implement** command additions, tool specs, workflow prompts.
- [ ] **Step 4: Pass; commit** `feat: wire progress card and DSH progress`.

---

### Task 6: End-to-end packaging smoke + docs

**Files:**
- Create: `tools/atd/tests/test_console_packaging.py`
- Modify: `README.md` (console section), `console/README.md` (create), `packaging/claude-code/README.md`

**Interfaces:**
- Test (skip if `node`/`npm` unavailable):
  1. temp out; `build.py --target claude-code --out <tmp>`.
  2. spawn `node <tmp>/claude-code/console/main.js --root <tmp>/.atd --port 0 --token test-token --web-root <tmp>/claude-code/console/web/dist`.
  3. wait up to 10s for `<tmp>/.atd/console.json`; assert mode `0o600`, `token === 'test-token'`, `port > 0`.
  4. `urllib.request` GET `http://127.0.0.1:<port>/api/health` → 200 JSON `{status:'ok'}`; GET `/` → 200 HTML containing `<div id="root"`; GET `/api/nope` → JSON 404.
  5. terminate process; wait; assert console.json removed.
- README: add "Console" section with `python3 build.py`, `npm --prefix console/web run dev`, `node console/dist/main.js --root .atd`, and `/atd-test-design:console`.

- [ ] **Step 1: Write failing test + docs.**
- [ ] **Step 2: Run fail** (`python3 -m unittest tools.atd.tests.test_console_packaging -v`).
- [ ] **Step 3: Implement** any fixes revealed by the smoke (static fallback, instance file, bundle).
- [ ] **Step 4: Run the test; run full Python suite and web tests.**
- [ ] **Step 5: Commit** `test: add console packaging smoke and docs`.

---

## Execution Handoff Note

Tasks are sequential and tightly coupled (build layout → server → package → E2E); do not parallelize Plan 4 across workers. One implementer (Native or a single Orca worker) should do Tasks 1–6 in order. Plan 3's parallel model does not apply here.

## Self-Review Checklist

- [ ] Spec §6.2/§7.8/§7.9 packaging, instance file, card, DSH scope covered.
- [ ] Review Focus items 1–5 each have a test in the owning task.
- [ ] `build.py` still builds when Node assets are present; no `node_modules` in dist.
- [ ] Card uses only `run-status`; no invented progress.
- [ ] Claude Code commands remain instructions; no pipeline execution in `console.md`.
