# ATD Console

本地 Web 控制台：运行 / 产品 / Agent / 技能 / 规则 / 设置。
运行态只读工具面；规则编辑是唯一写操作；产品页只读仓库根目录中的正式产物。

## 产品根与产品页

- `--root` 必须是 `<productRoot>/.atd`；`productRoot = dirname(root)` 是启动时的工作仓库。
- `pluginRoot` 是插件资产根（`tools/atd`、内置 `rules/`、`console/web/dist`、capabilities、agents/skills），与控制台源码分离。
- 产品页读取 `productRoot` 下的四个目录，默认 `cases/`、`specs/`、`keywords/`、`resources/`；可用
  `--product-dirs cases,specs,keywords,resources` 改名。
- 产品面只读：控制台不编辑正式产物、不执行 pytest、不写 `.atd` 或产品目录。
- 只读 API：
  - `GET /api/product/overview`
  - `GET /api/product/requirements`
  - `GET /api/product/requirement?path=<需求>`
  - `GET /api/product/cases?requirement=<需求>`
  - `GET /api/product/case?requirement=<需求>&file=<文件>&id=<用例>`
  - `GET /api/product/script?requirement=<需求>&file=<文件>`
  - `GET /api/product/file?kind=design|keyword|resource&path=<文件>`
- 所有产品 API 都要求 `x-atd-token`；相对路径经安全校验，拒绝 `..` 和符号链接逃逸。
- P0 不做入库 / promotion；`draftCount` / `publishedCount` / `linkedRun` 为 `null`，页面显示
  「未知 / 未关联」。
- 内容区全宽；默认首页是工作台。

## 工作区切换

- 侧边栏顶部是工作区切换器：点击显示已添加的工作区列表，右侧「+」打开添加对话框。
- 添加时通过服务端目录浏览器选择产品根目录（绝对路径），工作区名取目录名；选中 `.atd`
  目录时自动使用其父目录。工作区目录可以还没有 `.atd`，此时工作台为空。
- 切换后整个控制台都读新目录：工作台、运行、产品、规则、设置同步切换；前端清空旧查询并
  回到工作台。规则覆盖层跟随工作区的 `rules/`，显式 `--rules-root` 时保持该值。
- 工作区列表持久化到 `~/.atd-console/workspaces.json`（0600，可用
  `ATD_CONSOLE_WORKSPACES` 覆盖路径）。重启控制台时 `--root` 指向的目录成为当前工作区，
  已添加的列表保留。
- API：
  - `GET /api/workspaces`：列表与当前工作区。
  - `POST /api/workspaces`：body `{"path":"/abs/repo"}`，添加并切换。
  - `PUT /api/workspaces/active`：body `{"id":"/abs/repo"}`，切换已添加的工作区。
  - `GET /api/fs/dirs?path=<绝对路径>`：列出子目录；省略 `path` 时从主目录开始。
    只返回目录（含指向目录的符号链接），不读取文件内容；最多返回 1000 项。

## 工作台与运行信号

- 默认首页 `/workbench`；工作台聚合跨运行的待评审、待决策、失败门禁，以及进行中、最近完成和仓库健康。
- 服务端 `GET /api/workbench`；`GET /api/runs` 每行带 `signals`（待评审 / 待决策 / 失败门禁与合并计数）。
- 工具面只读批量命令：`node tools/atd/cli.js run-status-batch --root <productRoot>/.atd --json`。
  控制台缓存 5–10 秒，不逐运行 spawn。
- 待办口径：待评审 = `pending_reviews`；待决策 = `decisions.status === 'open'`；失败门禁 =
  `gates` 中 `fail/failed/blocked`。
- 运行列表默认按项目分组，可切平铺；支持项目 / 状态 / DAG / 阶段 / 只看有待办筛选与运行 ID / 项目搜索。
  不提供控制台新建运行。

## 运行详情

- `GET /api/runs/:projectId/:runId/gates`：读取 `gates/<GATE>.json` 与
  `coverage-obligation-ir.json`，返回逐道门禁、阻塞 / 提醒和覆盖义务；控制台只展示，不重算。
- `GET /api/runs/:projectId/:runId/overview`：汇总执行报告、测试点 / 用例计数、
  自动化文件数与显式运行 ↔ 需求关联。
- `GET /api/runs/:projectId/:runId/waivers`：只读汇总运行根的 `waiver-requests.json`、
  `artifacts/coverage-obligation-ir.json` 与 `artifacts/coverage-waiver.json`，
  列出待签 / 已签、预检提示和可复制的签署命令。token 模式下签名仍由独立操作员进程完成；
  OAuth 模式下可生成一次性 TP 审批链接，由控制台服务端完成签名与 G4。
- 视图为「概览 / 评审 / 产物 / 门禁 / 豁免 / 日志」；「豁免」页签只在运行存在
  `waiver-requests.json` 或 `artifacts/coverage-waiver.json` 时显示。
  阶段条只表达位置，不兼任导航。运行详情不展示代理看板。
- 「打开需求」只认显式入库字段（`run.json.requirement` 等）；没有记录时隐藏，
  不按项目名或目录名猜测。

## TP OAuth 登录与豁免审批链接

控制台支持两种认证模式：

- `token`（默认）：本机使用，`x-atd-token` 鉴权；豁免签署仍走独立终端。
- `oauth`：团队内网部署，所有 `/api/*`（除 health/auth）要求 TP 登录会话；`x-atd-token`
  被忽略。

启用 OAuth 需要同时设置：

```bash
export ATD_TP_OAUTH_AUTHORIZE_URL="https://tp.example.com/oauth/authorize"
export ATD_TP_OAUTH_TOKEN_URL="https://tp.example.com/oauth/token"
export ATD_TP_OAUTH_USERINFO_URL="https://tp.example.com/oauth/userinfo"
export ATD_TP_OAUTH_CLIENT_ID="atd-console"
export ATD_TP_OAUTH_CLIENT_SECRET="<secret>"
export ATD_CONSOLE_PUBLIC_URL="https://atd.example.com"
export ATD_CONSOLE_TRUST_PROXY=1
export ATD_LEDGER_KEY="<ledger key>"
node console/dist/main.js --root /srv/product/.atd --host 0.0.0.0 --port 5174
```

TP 侧回调地址为 `${ATD_CONSOLE_PUBLIC_URL}/api/auth/callback`。会话 Cookie 为
`HttpOnly`/`SameSite=Lax`，HTTPS 下加 `Secure`；默认空闲 8 小时、绝对 24 小时。
`ATD_LEDGER_KEY` 只在控制台服务进程环境，不返回给前端、不写日志；子进程默认剥离，
只有 `approve-waiver`、`check-coverage`、`check-gate --gate G4` 注入。

### 豁免审批链接

- `POST /api/runs/:p/:r/waivers/:waiverId/links`：生成 `k` 条一次性链接
  （CRITICAL 2 条，其他 1 条）；返回 `{links:[{link_id,url,expires_at}]}`。
  原始 token 只出现一次。
- `GET /api/waiver-links/:token`：链接摘要（需登录）。
- `POST /api/waiver-links/:token/approve`：记录 TP 身份；达到人数后控制台调用
  `approve-waiver`、`check-coverage` 和 `check-gate G4`。
- `POST /api/runs/:p/:r/waivers/:waiverId/approvals/reset`：清空审批并撤销未用链接。
- `DELETE /api/runs/:p/:r/waivers/:waiverId/links`：撤销该豁免的 active 链接。
- `POST /api/runs/:p/:r/gates/G4/run`：用服务端密钥重跑 G4。

token 模式下这些链接端点返回 `409 link_requires_oauth`。链接记录在
`ATD_CONSOLE_STATE_DIR/waiver-links`（默认 `~/.atd-console`），审批状态在
`waiver-approvals`；审计追加到运行根的 `waiver-approvals.jsonl`。链接默认 48 小时、
单次使用；重新生成会撤销旧链接。CRITICAL 的两位审批人必须是不同的 TP 用户。

A8 刷新后，控制台 watcher 监听 `artifacts/review-report.json` 哈希变化并自动重跑
`check-coverage` + G4（默认 5 秒轮询、24 小时过期，控制台重启后从标记恢复）。

Agent 本机等待审批事件（Claude Code 用后台任务）：

```bash
node tools/atd/cli.js wait-for-event --run-dir <run> --event waiver_approved \
  --waiver-id <id> --timeout 3600 --json
node tools/atd/cli.js wait-for-gate --run-dir <run> --gate G4 --expect pass \
  --timeout 3600 --json
```

事件落盘后命令退出，宿主重新调用 Agent；会话关闭或宿主不支持后台任务时，用户回会话
说“继续”。`wait-for-event` 匹配从当前审计日志开始的所有事件，已审批时立即返回。

## 规则来源与写入

控制台读取两层规则：

- 插件内置规则（`<插件根>/rules`）：只读；内置强制规则不可编辑。
- 项目覆盖层（默认 `<--root 的父目录>/rules`）：可写。可用 `--rules-root` 指定其他目录。

编辑内置规则时，控制台在覆盖层写入同 ID、`project` 作用域的覆盖规则，内置文件保持不变。
新规则只能使用 `project` 或 `user` 作用域。

工具面调用优先使用 `cli.js` / `dist/cli.js` / `cli.ts`。

## 主题

- **默认深色**；右上角太阳/月亮按钮切换浅色。选择写入 `localStorage` 的 `atd-theme`。
- 浅色是同一套 token 的可选映射，不是独立样式；所有页面共享同一组变量。
- token 定义在 `console/web/src/styles.css`：`--canvas`、`--surface`、`--surface-2`、
  `--border`、`--text`、`--text-muted`、`--accent`、`--accent-ink`、`--track` 等。
- 字体为 Inter Variable 与 JetBrains Mono，随前端构建本地打包，不依赖外网。
- 指引页的流水线是横向轨道：上方为阶段与门禁节点，轨道下方是「阶段职责」表和
  「门禁检查」说明。

## 开发

```bash
npm --prefix console install
npm --prefix console/web install
npm --prefix console run dev        # 后端，127.0.0.1:5174
npm --prefix console/web run dev    # 前端，Vite 代理 /api 到 5174
```

浏览器打开 Vite 地址，首次带 `?token=<token>`；token 会存入 `localStorage`。

## 构建与运行

```bash
npm --prefix console run build        # esbuild 单文件 dist/main.js
npm --prefix console/web run build    # 前端静态资源 dist/
node console/dist/main.js --root /path/to/product/.atd
node console/dist/main.js --root /path/to/product/.atd \
  --product-dirs cases,specs,keywords,resources
```

`--rules-root` 可覆盖规则覆盖层，默认是 `productRoot/rules`。

`main.js` 会写入 `.atd/console.json`（0600）：

```json
{"port":5174,"token":"…","pid":1234,"started_at":"…"}
```

正常退出（SIGINT/SIGTERM）时删除该文件；pid 不匹配时不会删除别人的实例。

## 插件命令

安装生成的插件后：

```
/atd-test-design:console
/atd-test-design:console --stop
```

## 测试

```bash
npm --prefix console test
npm --prefix console/web test
```
