# ATD HITL 配置上移到工作空间（设计）

日期：2026-12-07
状态：待实施

## 1. 背景与动机

当前 HITL（人在环）配置位于项目维度：
`<root>/projects/<project>/config.json` 的 `hitl` 子树。`init-run` 读取它并快照进
`run.json.hitl`，之后运行只认快照。

实际使用中的痛点：

- 一个 `.atd` 空间里通常有多个项目，每个项目都要重复配置同一套停点。
- 流程一旦 init，HITL 就被冻结；项目配置只影响下一次运行，缺少一个“空间级默认”。
- 概念上 HITL 是工具/空间的策略，不是某个测试项目的属性；放在项目维度会让使用者
  误以为要针对每个项目分别协商。

## 2. 已确认的决策

1. **配置只在工作空间维度**：`<root>/config.json` 的 `hitl` 子树。一个 `.atd` 根一份。
2. **不引入工具全局配置**（不做 `~/.atd` / `~/.config/atd` 之类）。
3. **项目级 `hitl` 彻底移除**：已有 `projects/*/config.json` 里的 `hitl` 子树不再参与
   新运行；文件本身不删除、不迁移。
4. **运行仍快照**：`init-run` 读取空间配置并写入 `run.json.hitl`；运行中修改空间配置
   只影响之后新建的运行。
5. **旧运行保持原样**：有 `hitl` 快照的继续用自己的快照；没有 `hitl` 的旧运行不做
   任何 HITL 检查。

## 3. 配置契约

文件：`<root>/config.json`

```json
{
  "version": 1,
  "hitl": {
    "requirement": false,
    "strategy": false,
    "test_points": false,
    "cases": true
  }
}
```

约定：

- 文件缺失，或文件存在但没有 `hitl`：使用默认值，只有 `cases=true`。
- JSON 非法、`hitl` 不是对象、已知字段不是布尔值：fail closed，报路径与原因，
  不静默回退。
- 允许文件里存在其他空间设置键；`set-hitl` 只改 `hitl` 子树，保留其他键。
- `init-run` 在 `<root>/config.json` 缺失时原子创建默认配置；已存在则不覆盖。

## 4. CLI 契约

```text
get-hitl --root <root> [--json]
set-hitl --root <root> [--enable requirement,strategy,test_points,cases]
                      [--disable requirement,strategy,test_points,cases] [--json]
```

- 移除 `--project`。旧命令继续传 `--project` 会因未知参数报错，避免静默改变含义。
- `get-hitl` 返回 `{ config, exists, path }`，`path` 为 `<root>/config.json`。
- `set-hitl` 返回 `{ config }`；至少提供一个 `--enable` / `--disable`；
  同一 stage 不能同时出现在两边。
- `get-hitl` 是只读操作，代理可调用以判断是否需要停点；`set-hitl` 是人的操作，
  代理不得调用（文档与控制台文案中强调）。

库函数相应改为：

- `workspaceHitlConfigPath(root)`
- `loadWorkspaceHitl(root)` / `ensureWorkspaceHitlConfig(root)` / `saveWorkspaceHitl(root, updates)`

## 5. 运行快照

`init-run` 写入：

```json
{
  "hitl": {
    "requirement": false,
    "strategy": false,
    "test_points": false,
    "cases": true,
    "source": "workspace",
    "config_version": 1,
    "snapshot_at": "2026-12-07T10:15:00Z"
  }
}
```

- `source` 从 `"project"` 改为 `"workspace"`。
- `open-review` / `check-review` / `reopen-review` 的判定逻辑不变，仍只读
  `run.json.hitl`。
- 变更流水线中 `strategy` / `test_points` 不适用的规则不变。

## 6. 控制台

- 后端 API：
  - `GET /api/hitl`
  - `PUT /api/hitl`
  - 移除 `GET/PUT /api/projects/:projectId/hitl`。
- `console/src/toolPlane.ts`：
  - `getHitl(config)`、`setHitl(config, body)`，不再接收 `projectId`，
    调用 CLI 时不再传 `--project`。
- 前端：
  - `ProjectHitlDrawer` → `WorkspaceHitlDrawer`，标题「空间默认」，
    不再接收 `projectId`；query key 改为 `['hitl']`。
  - `getProjectHitl` / `setProjectHitl` → `getWorkspaceHitl` / `setWorkspaceHitl`，
    请求 `/api/hitl`。
  - 抽屉放在 `features/settings/`；设置页（`/settings`）新增「人工评审（HITL）」卡片
    作为空间级入口，运行评审页保留同一个抽屉的快捷入口。
  - 文案保持：只影响之后新建的运行；当前运行使用创建时的 HITL 快照。

## 7. 迁移与兼容

- 已有运行：`run.json.hitl` 快照不动，行为不变。
- 已有项目配置：`projects/*/config.json` 的 `hitl` 子树被忽略；不删除、不迁移，
  避免多项目合并歧义。
- 空间已有 HITL 意图只存在于项目配置时，新运行会回到默认值；文档提示用
  `set-hitl --root <root>` 重设一次。
- `run.json` schema 不变；只有 `hitl.source` 的取值从 `project` 变为 `workspace`。
- `tool_contract_version` 从 `1.21` 升到 `1.22`：`get-hitl` / `set-hitl` 移除了必填
  输入 `project_id`，属于破坏性契约变更。同步更新 `versions.lock`、
  `tools/atd/tool_contract.json` 与 `test_versions.test.ts`。

## 8. 非目标

- 不在运行中修改 HITL，不提供 per-run 覆盖。
- 不做工具全局配置。
- 不做项目级覆盖。
- 不新增 HITL 阶段。

## 9. 反目标

- 运行中的 run 不得因空间配置变化而改变行为。
- 配置非法时不得静默回退默认值。
- 不得让代理通过 CLI 自行放宽 HITL。

## 10. 测试

工具面：

- `test_hitl_config.test.ts`：空间路径、默认值、只创建一次、保留其他键、非法配置
  fail closed、非布尔字段 fail closed。
- `test_init_run.test.ts`：快照 `source === "workspace"`；空间配置缺失时被创建。
- `test_cli_reviews.test.ts`：`get-hitl` / `set-hitl` 不带 `--project`；
  旧 `--project` 报未知参数；overlap / empty 校验保持。

控制台：

- `console/test/reviews.test.ts`：`/api/hitl` 的 GET/PUT、非法值 400、空 body 400、
  未授权 401；不再使用项目路由。
- `console/web/src/api/reviews.test.ts`：请求 `/api/hitl`。
- `console/web/src/features/run/reviews.test.tsx`：四个开关一次保存。

文档：

- `docs/usage.md`、`README.md`、`packaging/dsh/README.md`、
  `packaging/claude-code/commands/design.md`、`change.md`、`skills/atd-pipeline/SKILL.md`。

宿主打包：

- `packaging/dsh/lib/tools.js` 的 `atd_get_hitl` / `atd_set_hitl` 去掉 `project` 参数。
- `tools/atd/tool_contract.json` 的 inputs 去掉 `project_id`。

## 11. 并行切片与文件归属

| 切片 | 负责文件 |
| --- | --- |
| A 工具核心 | `tools/atd/hitl_config.ts`、`tools/atd/init_run.ts`、`tools/atd/tests/test_hitl_config.test.ts`、`tools/atd/tests/test_init_run.test.ts` |
| B CLI 与契约 | `tools/atd/cli.ts`、`tools/atd/tool_contract.json`、`tools/atd/tests/test_cli_reviews.test.ts` |
| C 控制台后端 | `console/src/toolPlane.ts`、`console/src/routes/reviews.ts`、`console/test/reviews.test.ts` |
| D 控制台前端 | `console/web/src/api/endpoints.ts`、`console/web/src/api/types.ts`、`console/web/src/features/settings/WorkspaceHitlDrawer.tsx`（新位置）、`console/web/src/features/settings/SettingsPage.tsx`、`console/web/src/features/run/RunReviewView.tsx`、`console/web/src/api/reviews.test.ts`、`console/web/src/features/settings/settings.test.tsx`、`console/web/src/features/run/reviews.test.tsx` |
| E 文档与宿主 | `docs/usage.md`、`README.md`、`packaging/dsh/README.md`、`packaging/claude-code/commands/design.md`、`packaging/claude-code/commands/change.md`、`packaging/dsh/lib/tools.js`、`tools/atd/tests/test_host_packaging.test.ts` |

依赖：A 定义库函数；B 依赖 A；C 依赖 B 的 CLI 契约；D 依赖 C 的 HTTP 契约；
E 依赖 A/B/C 的最终文案。B/C/D/E 可按已冻结的契约并行，但同一文件只由一个切片编辑。
