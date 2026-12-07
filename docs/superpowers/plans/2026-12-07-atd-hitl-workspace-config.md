# ATD HITL 工作空间配置 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 HITL 配置从项目维度上移到 `.atd` 工作空间维度，运行仍快照且只影响新 run。

**Architecture:** `<root>/config.json` 成为唯一 HITL 配置源；`init-run` 读取并快照进 `run.json.hitl`（`source: "workspace"`）。CLI 去掉 `--project`，控制台改为 `/api/hitl` 与空间级抽屉。运行中的 run 继续只读自己的快照。

**Tech Stack:** TypeScript (Node 20, tsx, node:test)、Fastify、React + TanStack Query、MSW、DSH 工具注册。

**Spec:** `docs/superpowers/specs/2026-12-07-atd-hitl-workspace-config-design.md`

## Global Constraints

- 配置路径固定 `<root>/config.json`；`<root>` 默认 `.atd`。
- 默认值：`requirement=false, strategy=false, test_points=false, cases=true`。
- 非法配置 fail closed，不静默回退。
- 运行中不得因空间配置变化而改变行为。
- 项目级 `hitl` 不再读取；不删除已有文件。
- `get-hitl` / `set-hitl` 是人的操作，代理不得调用。

## Review Focus

- 旧命令仍传 `--project`：必须报 `unrecognized arguments`（退出码 2），不能静默忽略。
- `<root>/config.json` 存在其他键时，`set-hitl` 必须保留它们。
- `<root>` 尚不存在时 `init-run` 仍应创建默认 `config.json` 并继续。
- 并发/重复 `init-run` 不得覆盖已有 `config.json`。
- 控制台请求失败时不得把 UI 显示成已保存（保持现有错误展示）。

---

### Task 1: 工作空间 HITL 库

**Files:**
- Modify: `tools/atd/hitl_config.ts`
- Test: `tools/atd/tests/test_hitl_config.test.ts`

**Interfaces:**
- Produces:
  - `workspaceHitlConfigPath(root: string): string` → `join(root, 'config.json')`
  - `loadWorkspaceHitl(root: string): { config: HitlConfig; exists: boolean; path: string }`
  - `ensureWorkspaceHitlConfig(root: string): { config: HitlConfig; created: boolean; path: string }`
  - `saveWorkspaceHitl(root: string, updates: Partial<HitlConfig>): HitlConfig`
  - 保留 `HitlStage`、`HITL_STAGES`、`HitlConfig`、`DEFAULT_HITL`、`validateHitlConfig`

- [ ] **Step 1: 改测试，断言空间路径与默认行为**

  - 路径断言 `join(root, 'config.json')`。
  - 缺失时 `exists=false`、默认仅 `cases=true`。
  - `ensure` 只创建一次。
  - `save` 保留 `theme` 等其他键。
  - 非法 JSON、非布尔字段抛 `ValueError`。
- [ ] **Step 2: 运行测试确认失败**
  Run: `node --import tsx --test tools/atd/tests/test_hitl_config.test.ts`
  Expected: FAIL（新函数不存在）。
- [ ] **Step 3: 实现空间版函数**

  以现有 `loadProjectHitl` / `ensureProjectHitlConfig` / `saveProjectHitl` 为模板，把
  path 改为 `<root>/config.json`，函数名改为 `*WorkspaceHitl`；`ensure` 写
  `{ version: 1, hitl: {...DEFAULT_HITL} }`。删除旧 `*ProjectHitl` 函数与
  `hitlConfigPath`。
- [ ] **Step 4: 运行测试确认通过**
  Run: `node --import tsx --test tools/atd/tests/test_hitl_config.test.ts`
  Expected: PASS。

### Task 2: init-run 快照来源改为 workspace

**Files:**
- Modify: `tools/atd/init_run.ts:17,98,129-134`
- Test: `tools/atd/tests/test_init_run.test.ts`

**Interfaces:**
- Consumes: `ensureWorkspaceHitlConfig`, `run.hitl.source`
- Produces: `run.json.hitl.source === 'workspace'`

- [ ] **Step 1: 更新/新增测试**

  - 现有快照测试断言 `source === 'workspace'`。
  - 新增：`initRun(root, 'P1', 'RUN-1', [doc])` 后 `<root>/config.json` 存在且
    `hitl.cases === true`。
- [ ] **Step 2: 运行测试确认失败**
  Run: `node --import tsx --test tools/atd/tests/test_init_run.test.ts`
  Expected: FAIL（仍为 `project`）。
- [ ] **Step 3: 改实现**

  `import { ensureWorkspaceHitlConfig }`；`const hitl = ensureWorkspaceHitlConfig(root)`；
  `source: 'workspace'`。保留 `config_version: 1` 与 `snapshot_at`。
- [ ] **Step 4: 运行测试确认通过**
  Run: `node --import tsx --test tools/atd/tests/test_init_run.test.ts`
  Expected: PASS。

### Task 3: CLI 与工具契约去掉 `--project`

**Files:**
- Modify: `tools/atd/cli.ts`（imports 约 127、`_cmd_get_hitl` 4307、`_cmd_set_hitl` 4337、命令定义 5045-5066）
- Modify: `tools/atd/tool_contract.json`（`atd.get_hitl` / `atd.set_hitl`）
- Modify: `versions.lock`、`tools/atd/tests/test_versions.test.ts`（契约版本 1.21 → 1.22）
- Test: `tools/atd/tests/test_cli_reviews.test.ts`

**Interfaces:**
- Consumes: `loadWorkspaceHitl(root)`, `saveWorkspaceHitl(root, updates)`
- Produces: `get-hitl --root <root> [--json]`、`set-hitl --root <root> [--enable ...] [--disable ...] [--json]`

- [ ] **Step 1: 改测试**

  - `set-hitl --root <dir>`（无 `--project`）成功。
  - `get-hitl --root <dir>` 返回更新后的配置。
  - 旧 `--project` 调用退出码 2，stderr 含 `unrecognized arguments`。
  - overlap / empty 校验保持。
- [ ] **Step 2: 运行测试确认失败**
  Run: `node --import tsx --test tools/atd/tests/test_cli_reviews.test.ts`
  Expected: FAIL（仍要求 `--project`）。
- [ ] **Step 3: 改实现**

  - 替换 import 为 `loadWorkspaceHitl` / `saveWorkspaceHitl`。
  - `_cmd_get_hitl` / `_cmd_set_hitl` 调 `String(args.root)`，删掉 project 参数。
  - 命令定义删除 `opt('project', { required: true })`，help 改为“空间人工评审配置”。
  - `tool_contract.json` 的 inputs 从 `["root", "project_id"]` / `["root", "project_id", ...]`
    改为 `["root"]` / `["root", "enable?", "disable?"]`。
- [ ] **Step 4: 运行测试确认通过**
  Run: `node --import tsx --test tools/atd/tests/test_cli_reviews.test.ts`
  Expected: PASS。

### Task 4: 控制台后端 `/api/hitl`

**Files:**
- Modify: `console/src/toolPlane.ts:838-894`
- Modify: `console/src/routes/reviews.ts`（imports、删除 `projectConfigPath`、路由 167-179）
- Test: `console/test/reviews.test.ts:271-327`

**Interfaces:**
- Consumes: CLI `get-hitl --root <root> --json`、`set-hitl --root <root> ... --json`
- Produces: `getHitl(config: ConsoleConfig)`、`setHitl(config: ConsoleConfig, body: Partial<HitlConfig>)`；`GET/PUT /api/hitl`

- [ ] **Step 1: 改测试**

  - 用 `/api/hitl` 替换 `/api/projects/P1/hitl`。
  - 断言流程保持：初始 `exists=false`、PUT 后 `exists=true`、非法值 400、空 body 400、未授权 401。
- [ ] **Step 2: 运行测试确认失败**
  Run: `node --import tsx --test console/test/reviews.test.ts`
  Expected: FAIL（404）。
- [ ] **Step 3: 改实现**

  - `getHitl(config)` / `setHitl(config, body)` 去掉 `projectId` 与 argv 里的 `--project`。
  - 路由改为 `app.get('/api/hitl')` / `app.put('/api/hitl')`；删除 `projectConfigPath` 与
    `safeJoin` import（若不再使用）。
- [ ] **Step 4: 运行测试确认通过**
  Run: `node --import tsx --test console/test/reviews.test.ts`
  Expected: PASS。

### Task 5: 控制台前端空间抽屉

**Files:**
- Move: `console/web/src/features/run/ProjectHitlDrawer.tsx` → `console/web/src/features/settings/WorkspaceHitlDrawer.tsx`
- Modify: `console/web/src/features/settings/SettingsPage.tsx`
- Modify: `console/web/src/features/settings/settings.test.tsx`
- Modify: `console/web/src/features/run/RunReviewView.tsx:30,522-526`
- Modify: `console/web/src/api/endpoints.ts:288-299`
- Modify: `console/web/src/api/reviews.test.ts:149-178`
- Modify: `console/web/src/features/run/reviews.test.tsx:559-...`

**Interfaces:**
- Produces:
  - `getWorkspaceHitl(): Promise<{ config: HitlConfig; exists: boolean; path: string }>`
  - `setWorkspaceHitl(config: Partial<HitlConfig>): Promise<{ config: HitlConfig }>`
  - `WorkspaceHitlDrawer({ open, onClose }: { open: boolean; onClose: () => void })`

- [ ] **Step 1: 改测试**

  - API 测试请求 `/api/hitl`。
  - 组件测试拦截 `GET/PUT /api/hitl`，断言四个开关一次 PUT。
- [ ] **Step 2: 运行测试确认失败**
  Run: `node --import tsx --test console/web/src/api/reviews.test.ts`
  Expected: FAIL（旧函数/URL）。
- [ ] **Step 3: 改实现**

  - endpoints 改名为 `getWorkspaceHitl` / `setWorkspaceHitl`，请求 `/api/hitl`。
  - 抽屉改名，去掉 `projectId`，query key 改 `['hitl']`，标题「空间默认」，
    文案保持“只影响之后新建的运行；当前运行使用创建时的 HITL 快照”。
  - `RunReviewView` 更新 import 与 props。
- [ ] **Step 4: 运行测试确认通过**
  Run: `node --import tsx --test console/web/src/api/reviews.test.ts`
  Expected: PASS。

### Task 6: DSH 宿主工具去掉 project

**Files:**
- Modify: `packaging/dsh/lib/tools.js:1718-1755`
- Test: `tools/atd/tests/test_host_packaging.test.ts:211-285`

**Interfaces:**
- Produces: `atd_get_hitl` / `atd_set_hitl` 参数只有 `root`、`enable?`、`disable?`、`json?`；
  buildArgs 不再拼接 `--project`。

- [ ] **Step 1: 改测试**

  - 断言 `root` 仍 required，`project` 不再是 required 参数。
  - `buildArgs('atd_set_hitl', { root: '.atd', enable: 'requirement,cases', disable: 'strategy' })`
    期望 `['set-hitl', '--root', '.atd', '--enable', 'requirement,cases', '--disable', 'strategy', '--json']`。
- [ ] **Step 2: 运行测试确认失败**
  Run: `node --import tsx --test tools/atd/tests/test_host_packaging.test.ts`
  Expected: FAIL。
- [ ] **Step 3: 改实现**

  删除两个工具定义里的 `project` 参数与 `--project` 拼接；描述改为“空间 HITL 配置”。
- [ ] **Step 4: 运行测试确认通过**
  Run: `node --import tsx --test tools/atd/tests/test_host_packaging.test.ts`
  Expected: PASS。

### Task 7: 文档

**Files:**
- Modify: `docs/usage.md:11-17,219-260`
- Modify: `README.md:203-...`
- Modify: `packaging/dsh/README.md:87-100`
- Modify: `packaging/claude-code/commands/design.md:36-42`
- Modify: `packaging/claude-code/commands/change.md:126`
- Modify: `skills/atd-pipeline/SKILL.md:24-27,82-83`

- [ ] **Step 1: 更新配置位置与命令**

  所有“项目配置位于 `<root>/projects/<project>/config.json`”改为
  “空间配置位于 `<root>/config.json`”；目录树、命令示例去掉 `--project`；
  补一句“已有项目 `hitl` 子树被忽略，运行仍用创建时快照”。
- [ ] **Step 2: 校对**

  Run: `grep -rn "get-hitl.*--project\|set-hitl.*--project\|projects/<project>/config.json\|projects/:projectId/hitl" docs README.md packaging tools/atd/tool_contract.json`
  Expected: 无输出。

### Task 8: 全量验证

- [ ] **Step 1: 类型检查**
  Run: `npm run typecheck`
  Expected: 0 errors。
- [ ] **Step 2: 工具面测试**
  Run: `npm run test:atd`
  Expected: 全绿。
- [ ] **Step 3: 控制台测试**

  按仓库现有脚本运行 console 测试（`console/package.json`）；若脚本缺失，用
  `node --import tsx --test` 覆盖 `console/test/*.test.ts` 与前端 vitest。
  Expected: 全绿。
- [ ] **Step 4: 构建**
  Run: `npm run build`
  Expected: 成功；`tools/atd/dist/cli.js` 与 `console/dist/main.js` 更新。
- [ ] **Step 5: 残留引用扫描**
  Run: `grep -rn "ProjectHitl\|getProjectHitl\|setProjectHitl\|/api/projects/.*/hitl\|loadProjectHitl\|saveProjectHitl\|ensureProjectHitlConfig" --exclude-dir=node_modules --exclude-dir=dist .`
  Expected: 无输出。
