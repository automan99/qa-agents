# 控制台 TP 单点登录与豁免审批链接设计

- 日期：2026-12-07
- 状态：草案（待评审）
- 范围：`console/`、`tools/atd/` 的少量 CLI 扩展、控制台前端

## 1. 背景与问题

当前豁免（waiver）审批必须由一个人在**独立终端**完成：

```bash
export ATD_LEDGER_KEY="..."
node tools/atd/cli.js approve-waiver --run-dir "$RUN" --input "$RUN/waiver-requests.json" --json
node tools/atd/cli.js check-gate --gate G4 --run-dir "$RUN"
```

控制台的「豁免」页只读展示 `waiver-requests.json`、预检问题和这段命令；`ATD_LEDGER_KEY`
刻意不进控制台（`console/src/runWaivers.ts:486-509`，`console/README.md:55-63`）。

同时，控制台只绑定 `127.0.0.1`，API 只有**单个共享静态 token**
（`console/src/auth.ts`、`console/src/config.ts:85-88`），没有用户身份。于是：

- 每次豁免都要打断当前工作，换终端、设环境变量、敲命令；
- 多人协同时只能靠转发命令和密钥，无法回答“是谁批的”；
- 共享 token 无法支撑团队共用一个内网控制台。

## 2. 目标

1. 控制台部署为团队可访问的内网地址，所有用户通过 **TP OAuth2 扫码登录**，服务端持有每用户会话。
2. 出现豁免请求时，控制台生成**一次性审批链接**；负责人打开链接、TP 登录后即可审批，不再需要终端和手工命令。
3. 控制台服务端在审批通过后完成**签名**并执行 **G4 门禁**，使运行可以继续。
4. 每一次生成链接、审批、签署、门禁检查都留下可追溯的身份审计（谁、何时、哪条链接、哪条豁免）。
5. 保留现有本机 token 模式，本地开发、测试和 `/atd-test-design:console` 命令不受影响。

## 3. 非目标

- **不做角色/权限注册表**：不校验审批人是否“应该”审批；链接持有者即授权，只保证留痕。
- **不自动发送链接**：控制台只生成并展示链接，由使用者自行通过 IM/邮件等渠道转发。
- **不实现每用户工作区**：工作区选择仍是控制台实例级状态（见 §14 已知限制）。
- **不做多实例/高可用**：同一产品根只允许一个控制台实例；链接状态存本机状态目录。
- **不改豁免语义**：`coverage-waiver.schema.json`、`ledger_digest`、有效期上限、CRITICAL 双人、职责分离等校验保持原样。
- **不做非对称签名**：继续使用 HMAC + `ATD_LEDGER_KEY`。
- **不在控制台编辑豁免正文**：审批人只能查看并确认，不能改 `rationale`、补偿性验证或 `expires_at`。

## 4. 关键决策

| 决策 | 内容 | 理由 |
| --- | --- | --- |
| D1 | **整个控制台**接 TP 登录，而非只有豁免链接页 | 共享部署后静态 token 无法区分人；评审、规则编辑同样需要身份 |
| D2 | 链接持有者即可审批，不校验角色 | 用户明确要求；治理靠“一次性链接 + 审计留痕” |
| D3 | `ATD_LEDGER_KEY` 移到控制台服务进程环境 | 不换终端就必须有人持钥；控制台成为“独立操作员进程” |
| D4 | 控制台签署后**立即执行 G4** | 代理环境没有密钥，无法验签；G4 必须由持钥进程完成 |
| D5 | 保留现有硬校验（CRITICAL 双人、职责分离、有效期上限、ledger digest、签名） | 这些是覆盖治理的不变量，不因登录方式改变 |
| D6 | OAuth 模式忽略 `x-atd-token`；token 模式保持原行为 | 避免静态 token 绕过身份；同时保住本地开发与测试 |
| D7 | 链接状态存控制台状态目录，URL 只带原始 token | 链接不依赖当前激活工作区，切换工作区不会让已发链接失效 |
| D8 | `approved_by` 写入 TP 显示名；审计另存 TP 稳定 ID | 保持可读性与现有职责分离检查；审计用不会重名的 ID |
| D9 | 评审提交也携带 TP 身份 | 控制台已有评审写路径，顺手补齐 `submitted_by`/`approved_by`，成本低 |
| D10 | 链接能力只在 OAuth 模式启用 | token 模式没有可信个人身份；保持现有只读页 + 命令提示，链接端点返回 `409 link_requires_oauth` |
| D11 | 审批状态按 **waiver 聚合**，链接只是令牌 | CRITICAL 双人、重试、撤销需要一个唯一状态源；不能把 approvals 分散在多个链接记录里 |
| D12 | 控制台子进程默认剥离 `ATD_LEDGER_KEY`，只对签署/覆盖/门禁三个调用注入 | 防止密钥被无关的 `run-status`、评审、决策子进程继承 |
| D13 | 签署后由控制台依次跑 `check-coverage` 与 `check-gate G4`；A8 重跑仍归流水线代理 | 控制台不能代替 A8 独立评审；G4 结果如实展示，A8 过期时提示回会话 |
| D14 | 会话唤醒采用**本机后台等待**（附录 B 方案 A） | 控制台不反向连本机 socket；Agent 等待共享 run 目录里的落盘事件，宿主在后台任务退出时重新调用 Agent |
| D15 | 保留 HMAC；增加控制台 **G4 watcher** 监听 A8 评审刷新 | 不切非对称时，Agent 没有密钥跑不了 G4；watcher 在 `review-report.json` 变化后自动重跑 `check-coverage` + G4 |

## 5. 总体流程

### 5.1 登录

```text
浏览器                     控制台                          TP
  │  GET /                     │                             │
  │ ─────────────────────────► │                             │
  │  SPA 加载，GET /api/auth/me│                             │
  │ ─────────────────────────► │ 401                         │
  │ ◄───────────────────────── │                             │
  │  GET /api/auth/login       │                             │
  │ ─────────────────────────► │ 生成 state，302             │
  │ ◄───────────────────────── │                             │
  │  302 到 TP authorize（扫码页由 TP 渲染）                  │
  │ ───────────────────────────────────────────────────────► │
  │ ◄─────────────────────────────────────────────────────── │
  │  GET /api/auth/callback?code&state                        │
  │ ─────────────────────────► │ 校验 state，换 token，取 userinfo
  │                            │ 建会话，Set-Cookie          │
  │ ◄───────────────────────── │ 302 return_to               │
  │  SPA 正常加载，/api 带 Cookie                             │
```

### 5.2 豁免审批

```text
发起人（任意登录用户）            负责人浏览器                    控制台服务端
  │ 在豁免页点“生成审批链接”          │                              │
  │ ────────────────────────────────►│ POST .../waivers/:id/links   │
  │ ◄────────────────────────────────│ {url, expires_at}            │
  │ 复制链接，通过 IM 发给负责人       │                              │
  │                                 │ 打开 /waiver/<token>          │
  │                                 │ ────────────────────────────►│ 校验 token、过期、状态
  │                                 │ ◄────────────────────────────│ 豁免摘要（需登录）
  │                                 │ TP 登录（如未登录）            │
  │                                 │ 查看豁免内容，点“确认豁免”      │
  │                                 │ ────────────────────────────►│ 记录审批人
  │                                 │                              │ 达到人数 → CLI approve-waiver
  │                                 │                              │ → check-coverage → check-gate G4
  │                                 │ ◄────────────────────────────│ signed / gate 结果
```

## 6. TP OAuth2 登录

### 6.1 接入方式

- 采用标准 **OAuth2 Authorization Code** 流程。
- 授权页和扫码二维码由 TP 负责，控制台只做 302 跳转和回调。
- 不要求 TP 返回角色；只需要稳定用户标识和显示名。

### 6.2 配置

全部通过环境变量（或启动参数）提供，密钥不落仓库：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `ATD_TP_OAUTH_AUTHORIZE_URL` | OAuth 模式必填 | TP 授权端点 |
| `ATD_TP_OAUTH_TOKEN_URL` | 必填 | 换 token 端点 |
| `ATD_TP_OAUTH_USERINFO_URL` | 必填 | 用户信息端点 |
| `ATD_TP_OAUTH_CLIENT_ID` | 必填 | 控制台注册的 client id |
| `ATD_TP_OAUTH_CLIENT_SECRET` | 必填 | client secret，仅服务端环境 |
| `ATD_TP_OAUTH_SCOPE` | 可选 | 默认 `openid profile` 或按 TP 文档 |
| `ATD_TP_OAUTH_USER_ID_FIELD` | 可选 | userinfo 中稳定 ID 字段，默认 `sub` |
| `ATD_TP_OAUTH_USER_NAME_FIELD` | 可选 | 显示名字段，默认 `name` |
| `ATD_CONSOLE_PUBLIC_URL` | OAuth 模式必填 | 外部访问地址，如 `https://atd.example.com`；用于 `redirect_uri`、链接生成和 Origin 白名单 |
| `ATD_CONSOLE_TRUST_PROXY` | 可选 | 置 `1` 时信任 `X-Forwarded-Proto/Host`（反向代理后） |
| `ATD_LEDGER_KEY` | 豁免签署必填 | 仅控制台服务进程环境 |
| `ATD_WAIVER_LINK_TTL_HOURS` | 可选 | 链接默认有效期，默认 48 小时 |

启动时校验：如果配置了任一 `ATD_TP_OAUTH_*` 但配置不完整，**无法启动**并打印缺项；
完全未配置时进入 token 模式（本地开发/测试）。

### 6.3 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/login?return_to=<path>` | 生成 state（服务端保存，10 分钟、单次），302 到 TP |
| GET | `/api/auth/callback?code&state` | 校验 state，换 token，调 userinfo，建会话，302 回 `return_to` |
| GET | `/api/auth/me` | 返回 `{authenticated, user, authMode}` |
| POST | `/api/auth/logout` | 删除会话和 Cookie |

- `return_to` 只允许同源、以 `/` 开头的路径；拒绝 `//`、绝对 URL 和反斜杠，防开放重定向。
- state 存服务端内存 Map，带 TTL 和一次性消费；回调失败返回 400 并提示重新登录。
- 交换 token 和取 userinfo 使用 Node 内置 `fetch`，超时 10 秒；失败返回 502，不写会话。

### 6.4 会话

- Cookie 名：`atd_session`；`HttpOnly`、`SameSite=Lax`、`Path=/`；`ATD_CONSOLE_PUBLIC_URL` 为 `https://` 时加 `Secure`。
- 值：32 字节随机数的 base64url；服务端内存 Map 保存
  `{user:{id,name,email?}, createdAt, expiresAt}`。
- 空闲/绝对过期：8 小时；每次请求刷新活动时间（滑动过期），绝对上限 24 小时。
- 登录成功后重新生成 session id（防会话固定）。
- 进程重启会清空会话，用户重新扫码登录；这是可接受的取舍（非目标：持久会话）。
- 会话 Map 有上限（例如 1000）并清理过期项，避免内存泄漏。

### 6.5 认证钩子改造

`console/src/auth.ts` 改为按 `config.authMode` 分支：

- `token`：保持现状（`x-atd-token`；`/api/events` 支持 `?token=`）。
- `oauth`：
  - `/api/health`、`/api/auth/*` 免认证；
  - 其余 `/api/*` 要求有效会话 Cookie；`x-atd-token` **一律忽略**；
  - `/api/events` 使用 Cookie（EventSource 同源会自动携带），不再需要 query token；
  - 401 响应体带 `{error:'unauthorized', login_url:'/api/auth/login?return_to=...'}`，便于前端跳转。

`request.user` 通过装饰器挂到请求上，供写接口记录身份。

**token 模式下不启用链接审批**：没有可信个人身份，无法回答“是谁批的”。豁免页保持
现有的只读展示 + 终端命令提示；所有 `/api/.../waivers/:id/links` 与
`/api/waiver-links/*` 返回 `409 link_requires_oauth`。这是有意的能力差异，不做合成身份。

### 6.6 前端

- 启动时调用 `/api/auth/me`；`authMode==='oauth'` 且未登录时跳转
  `/api/auth/login?return_to=<当前 path+query>`。
- token 模式保持现有 `?token=` bootstrap 和 `localStorage` 逻辑
  （`console/web/src/api/client.ts`），不做行为变更。
- 全局 401 拦截：OAuth 模式跳登录；token 模式维持现有错误展示。
- 侧边栏/设置页显示当前用户名称和“退出登录”。
- 豁免链接页 `/waiver/:token` 是独立路由：不渲染侧边栏，只显示豁免摘要、登录状态、
  审批按钮和结果；OAuth 模式下未登录时先登录再回到该页。

### 6.7 Origin 与 CSRF

- `assertJsonWrite` 的白名单增加 `ATD_CONSOLE_PUBLIC_URL` 的 origin。
- `ATD_CONSOLE_TRUST_PROXY=1` 时用 `X-Forwarded-Proto`/`X-Forwarded-Host` 计算允许的 origin；
  否则维持现有 Host 推导。
- 保留 `SameSite=Lax` + JSON content-type + Origin 校验三重约束。
- OAuth 回调是 GET、无写操作；state 防 CSRF。

## 7. 豁免审批链接

### 7.1 生成

- 入口：运行详情的「豁免」页，每条待签豁免显示「生成审批链接」按钮（仅 OAuth 模式）。
- API：`POST /api/runs/:projectId/:runId/waivers/:waiverId/links`（需登录）。
- 行为：
  1. 校验运行、豁免存在于 `waiver-requests.json`，且尚未签署；
  2. 读取该 waiver 的审批状态，计算还需要的审批人数
     `k = requiredApprovers - 已有不同审批人数`（CRITICAL 为 2，其他为 1）；
     `k <= 0` 或已签署时返回 409；
  3. 撤销该 waiver 此前所有**未使用**的链接（轮换，避免旧链接继续可用）；
  4. 一次性生成 `k` 条链接：每条 32 字节随机 token、独立 `link_id = sha256(token)`；
  5. 链接记录写入控制台状态目录（见 §7.3）；
  6. 返回 `{links:[{link_id, url, expires_at}]}`，**原始 token 只在此响应中出现一次**；
     发起人可以把多条链接分别转发给不同的人；
  7. 每条链接写审计 `link_created`。
- 任何登录用户都可以生成；不校验角色。审计记录生成者身份。
- `url = ${ATD_CONSOLE_PUBLIC_URL}/waiver/<token>`。

### 7.2 生命周期

```text
active --打开并审批--> used（单次）
active --超过 expires_at--> expired（读时派生，不写状态）
active --重新生成/显式撤销--> revoked
used/expired/revoked --再次打开--> 410
未知 token --> 404
```

- 默认 TTL：`min(now + ATD_WAIVER_LINK_TTL_HOURS, waiver.expires_at)`。
- 每条链接单次使用；CRITICAL 一次生成两条链接，可同时有效，分别发给两位不同的人。
- 已签署的豁免不再生成链接。

**豁免级审批状态**（与链接状态分开）：

```text
none --第一位审批--> partial --达到人数且签署成功--> signed
partial --签署失败--> error --重置审批--> none
```

- `approvals` 按 waiver 聚合，不分散在链接记录里；链接被消费只影响链接状态。
- `error` 时保留审批记录和错误原因；发起人可在控制台「重置审批」后重新生成链接。
- 重置是可审计操作：清空 approvals、把未使用链接置为 revoked、写审计 `approvals_reset`。
- 达到人数但签署失败时，不自动清除任何人的审批；必须显式重置，避免静默丢痕。

### 7.3 存储

- 状态目录：`ATD_CONSOLE_STATE_DIR`，默认 `~/.atd-console`；权限 `0600`。
- 链接记录：`<state>/waiver-links/<link_id>.json`，只存 `link_id`（哈希），不存原始 token。
- 豁免审批状态：`<state>/waiver-approvals/<sha256(run_dir + "\0" + waiver_id)>.json`，
  按 waiver 聚合 approvals。
- 链接记录包含绝对 `run_dir`，链接解析不依赖当前激活工作区（见 §9 的白名单校验）。
- 链接记录结构：

```json
{
  "link_id": "sha256:<hex>",
  "waiver_id": "WVR-...",
  "project_id": "P",
  "run_id": "R",
  "run_dir": "/abs/path/.atd/projects/P/runs/R",
  "created_at": "2026-12-07T10:00:00Z",
  "created_by": {"id": "tp-123", "name": "张三"},
  "expires_at": "2026-12-09T10:00:00Z",
  "status": "active",
  "used_at": null,
  "used_by": null,
  "revoked_at": null
}
```

- 审批状态结构：

```json
{
  "waiver_id": "WVR-...",
  "run_dir": "/abs/path/.atd/projects/P/runs/R",
  "required_approvers": 2,
  "status": "partial",
  "approvals": [
    {
      "tp_user_id": "tp-456",
      "tp_user_name": "李四",
      "at": "2026-12-07T11:00:00Z",
      "link_id": "sha256:<hex>"
    }
  ],
  "last_error": null,
  "updated_at": "2026-12-07T11:00:00Z"
}
```

- 写入使用临时文件 + rename（原子写），并在同一实例内用按 `run_dir + waiver_id` 的
  互斥锁串行化生成、审批、重置和签署。

### 7.4 链接页

- 路由：`GET /waiver/<token>`（SPA）；服务端只返回静态资源，不做 token 校验。
- 页面加载后调用 `GET /api/waiver-links/:token`：
  - 未登录：401 → 前端跳 TP 登录，`return_to=/waiver/<token>`；
  - 无效：404；
  - 过期/已用/撤销：410；
  - 有效：返回豁免摘要（义务、风险、理由、残余风险、责任人、补偿性验证、整改计划、
    到期时间、当前审批人数）和 `canApprove`。
- 页面明确显示“链接持有者即可审批；审批人身份会记录在审计中”。
- 审批按钮点击后二次确认，提交 `POST /api/waiver-links/:token/approve`。
- 页面设置 `Referrer-Policy: no-referrer`，避免 token 通过 Referer 外泄。
- 页面不展示 `ATD_LEDGER_KEY` 或任何密钥。

### 7.5 审批与签署

1. 校验链接有效、未使用、未过期；校验会话。
2. 读取该 waiver 的审批状态；同一 TP 用户不能在同一条豁免上重复审批（409）：
   CRITICAL 必须是两个不同的人。
3. 把本次审批人追加到 **waiver 级审批状态** 的 `approvals`，并将链接标记 `used`
   （两者在同一互斥锁内原子完成）。
4. 读取 `waiver-requests.json` 中该 `waiver_id` 的请求，构造**派生请求**：
   - `approved_by` = 审批状态里累计的审批人显示名（按时间顺序去重）；
   - `approved_at` = 当前 UTC 时间；
   - `expires_at`、`waiver_id`、`obligation_id`、理由、补偿性验证、整改计划保持原样。
5. 判断人数是否满足：
   - `CRITICAL`：至少 2 名不同审批人；
   - 其他：至少 1 名。
   不满足时返回 `202 {status:'pending_approval', approvals:[...], required_approvers}`
   并保持 `partial`，不签名。
6. 满足时调用工具面（见 §8）：
   - `approve-waiver --input <派生请求文件> --operator <TP 身份>`；
   - 成功后执行 `check-coverage`（对齐流水线要求，刷新台账协调视图）；
   - 再执行 `check-gate --gate G4 --run-dir <run_dir>`。
7. 返回：
   - `{status:'signed', waiver_id, coverage:{...}, gate:{passed, blockers}}`；
   - `approve-waiver` 失败：`422 {status:'sign_failed', error}`，
     审批状态置 `error`、保留 `approvals` 与 `last_error`；
   - `check-coverage` 失败：`{status:'signed_coverage_failed', ...}`，签名已落盘，
     展示失败原因并允许重试；
   - G4 未通过（例如 A8 评审过期）：`{status:'signed_gate_failed', ...}`，
     豁免仍然有效，页面展示阻塞项，并提示回会话重跑 A8，然后在控制台点「重新检查 G4」。
8. 审计每一步（`approved`、`sign_attempted`、`signed`、`coverage_checked`、
   `gate_checked`、`sign_failed`）。
9. 重置：`POST /api/runs/:p/:r/waivers/:waiverId/approvals/reset` 清空 approvals、
   撤销未使用链接、状态回 `none`，写审计 `approvals_reset`；之后可重新生成链接。
   任何登录用户可执行，审计记录执行者。

工具面细节：控制台不直接 import 签名实现，统一经 `toolPlane` 调用 CLI，保持
`coverage-waiver.json`、事件和锁行为只有一套实现。

### 7.6 与现有数据的兼容

- 已经由终端签好的 `coverage-waiver.json` 不受影响；链接只针对尚未签署的
  `waiver-requests.json`。
- 如果 `waiver-requests.json` 里已有建议的 `approved_by`，**忽略并覆盖**为真实审批人。
- 已存在的 `waiver_id` 不允许重复签署（CLI 现有行为会拒绝覆盖）。
- 派生请求文件写到 `<run_dir>/waiver-links/<link_id>.request.json` 供审计；不含密钥。

### 7.7 自动化边界（签署之后）

**自动完成（无需任何命令）**：

1. 审批人点击确认后，控制台在同一请求内完成签名；
2. 自动执行 `check-coverage`；
3. 自动执行 `check-gate --gate G4` 并写入 `gates/G4.json`；
4. 写审计、刷新运行详情和 SSE。

**唤醒本机 Agent（方案 A，已选定）**：

- 共享控制台**不反向连接本机 socket**。Agent 在让用户去审批前，用宿主的后台任务启动：
  ```bash
  atd wait-for-event --run-dir <run> --event waiver_approved \
    --waiver-id <id> --timeout 3600 --json
  ```
- 审批成功后，`approve-waiver` 把 `waiver_approved` 写入共享 run 目录的
  `logs/audit.jsonl`；等待进程看到事件后退出，宿主（Claude Code 的 Bash 后台任务）
  重新调用 Agent。
- 如果控制台还执行了 `check-coverage`/G4，Agent 可以继续等待
  `atd wait-for-gate --gate G4 --expect pass`，或直接读取 `gates/G4.json`。
- 前提：Agent 本机挂载了共享控制台读取的同一个 `productRoot/.atd`。
  不共享时按附录 B 方案 B 改用控制台长轮询。
- 降级：宿主不支持后台任务（DSH v1 待验证）或会话已关闭时，仍需用户回会话说“继续”。
- 事件匹配只认落盘记录，唤醒消息本身不算审批通过；Agent 醒来后仍要读
  `waiver-approvals.jsonl` / `coverage-waiver.json` 校验。

**A8 独立评审重跑与 G4 自动重检（watcher）**：

- A8 重跑仍是流水线代理的职责（独立评审代理），控制台不能替代。
- 方案 A 让 Agent 在签署完成后被自动唤醒，因此 A8 重跑可以由 Agent 自动发起。
- 控制台在签署后注册一个 **G4 watcher**：
  - 记录签署时的 `artifacts/review-report.json`（以及 `review-obligations.json`）
    内容哈希；
  - 每 5 秒轮询一次；哈希变化说明 A8 已刷新；
  - 自动重跑 `check-coverage` + `check-gate --gate G4`，写 `gates/G4.json`，
    发 SSE 和审计 `gate_rechecked`（trigger=`a8_refreshed`）；
  - G4 通过后停止；未通过则继续等待下一次 A8 刷新；
  - 默认 24 小时后过期，避免永久占用；运行被删除时立即停止；
  - watcher 标记写到 `<state>/g4-watchers/<run_key>.json`，控制台重启后恢复；
  - 同一运行只允许一个 watcher。
- 保留「重新检查 G4」按钮作为手动触发和 watcher 失效时的兜底。

**为什么不在签署后强制等待 A8**：

- 当前 `G4` 的实现只校验 `review-report.json` 的完成度、结论、评分和 findings，
  不校验评审报告与最新产物集合的哈希绑定；因此“先重跑 A8”是流程治理要求，
  不是 G4 的机器阻塞项。
- 控制台自动跑 G4 能立即给出当前门禁结果；如果流水线规则要求 A8 刷新，Agent 被
  唤醒后重跑 A8，控制台可再次执行 G4（或由 Agent 用公钥执行）。

**可选增强（本期不做）**：

- 非对称签名（Ed25519）让代理用公钥自行验签并跑 G4，去掉对控制台持钥和 watcher
  的依赖（附录 A）；
- run 目录不共享时的控制台长轮询与 agent token（附录 B 方案 B）。

## 8. 身份、签名与审计

### 8.1 密钥

- `ATD_LEDGER_KEY` 只存在于控制台服务进程环境（systemd `EnvironmentFile`、Docker secret 等，权限 `0600`）。
- 控制台不通过任何 API 返回密钥；不写日志；不传给前端。
- **子进程默认剥离密钥**：`toolPlane` 的 spawn 辅助函数默认从 `process.env` 删除
  `ATD_LEDGER_KEY`；只有以下三个调用显式注入：
  `approve-waiver`、`check-coverage`、`check-gate --gate G4`（以及未来同样需要验签的门禁）。
  `run-status`、评审、决策、规则等子进程一律拿不到密钥。
- 代理/子进程环境仍不注入该密钥；这条约束针对流水线代理，控制台自身的签署调用是
  唯一例外。
- 控制台以服务账号调用 CLI，CLI 的 `operator` 不再取 OS 用户，而是控制台传入的 TP 身份。

### 8.2 CLI 扩展

- `approve-waiver` 增加 `--operator <string>`：
  - 写入 `waiver_approved` 事件的 `operator` 字段；
  - 未传时保持现有 `process.env.USER` 行为。
- `submit-review` 增加 `--by <string>`，控制台传入 TP 身份，写入
  `submitted_by`/`approved_by`；未传时保持 `local:session`。
- 这两个参数都只是“身份声明”，不改变签名与校验逻辑；可信度由控制台会话保证。

### 8.3 审计

- 文件：`<run_dir>/waiver-approvals.jsonl`，追加写，每行一个 JSON 对象。
- 字段：

```json
{
  "at": "2026-12-07T11:00:00Z",
  "action": "link_created|approved|sign_attempted|signed|coverage_checked|gate_checked|sign_failed|approvals_reset|link_revoked",
  "project_id": "P",
  "run_id": "R",
  "waiver_id": "WVR-...",
  "link_id": "sha256:<hex>",
  "actor": {"provider": "tp", "id": "tp-456", "name": "李四", "email": "..."},
  "ip": "10.0.0.1",
  "user_agent": "...",
  "result": "ok|error",
  "error": null
}
```

- 不记录原始链接 token、Cookie、`ATD_LEDGER_KEY`。
- IP 在 `ATD_CONSOLE_TRUST_PROXY=1` 时取 `X-Forwarded-For` 最后一跳；否则取 socket 地址。
- 审计写失败不阻断审批，但要在响应和日志中告警（治理取舍弃）。

### 8.4 签名内容与身份

- HMAC 覆盖的是 `approved_by`、时间、ledger digest、豁免正文；因此
  `approved_by` 必须是真实审批人的显示名。
- 显示名从 TP userinfo 读取；缺失时回退到 `tp:<id>`。
- 审计中的 `actor.id` 使用稳定 TP ID，解决同名问题。
- 现有职责分离检查（批准人不能是设计者或 `residual_risk_owner`）保留。
  如果审批人同名冲突，CLI 会拒绝；页面提示“请转发给其他人”，不静默放宽。

## 9. 安全边界

| 威胁 | 处理 |
| --- | --- |
| 静态 token 绕过身份 | OAuth 模式完全忽略 `x-atd-token` |
| CSRF | `SameSite=Lax` + JSON content-type + Origin 白名单 + OAuth state |
| 开放重定向 | `return_to` 只允许同源相对路径 |
| 链接泄露到日志 | 控制台无请求日志；反向代理需对 `/waiver/` 路径做日志脱敏；页面 `Referrer-Policy: no-referrer` |
| 链接被转发 | 一次性、短 TTL、重新生成即撤销旧链接、全程审计（用户已接受此风险） |
| 密钥泄露 | 仅服务进程环境；`0600`；不落仓库、不进 API、不进日志 |
| 会话固定 | 登录后重新生成 session id |
| 会话被盗 | HttpOnly + Secure（HTTPS）+ 8 小时滑动过期 |
| 反向代理协议错误 | `atd_console_trust_proxy`，只信任受控代理 |
| 路径逃逸 | 链接记录由服务端生成；打开时校验 `run_dir` 落在已注册工作区或允许根内 |

**`run_dir` 白名单（明确口径）**：

- 合法集合 = 启动时的 `productRoot` + `~/.atd-console/workspaces.json` 中所有
  `productRoot`（含当前激活工作区）。
- 打开链接时对 `run_dir` 和每个白名单 `productRoot` 取 `realpath`，要求 `run_dir`
  位于某个 `productRoot` 之下；拒绝符号链接逃逸。
- 工作区被移除后，指向它的链接返回 `410 workspace_unavailable`；把同一路径重新加入
  工作区即可恢复。
- `WorkspaceManager` 需要传入豁免链接路由（当前只传给 workspace 路由），用于取白名单。
- 不以当前 `config.root` 为唯一依据，否则切换工作区会让已发链接失效（与 D7 冲突）。

## 10. 配置与部署

启动示例（内网共享实例）：

```bash
export ATD_CONSOLE_PUBLIC_URL="https://atd.example.com"
export ATD_TP_OAUTH_AUTHORIZE_URL="https://tp.example.com/oauth/authorize"
export ATD_TP_OAUTH_TOKEN_URL="https://tp.example.com/oauth/token"
export ATD_TP_OAUTH_USERINFO_URL="https://tp.example.com/oauth/userinfo"
export ATD_TP_OAUTH_CLIENT_ID="atd-console"
export ATD_TP_OAUTH_CLIENT_SECRET="<secret>"
export ATD_CONSOLE_TRUST_PROXY=1
export ATD_LEDGER_KEY="<ledger key>"

node console/dist/main.js --root /srv/product/.atd --host 0.0.0.0 --port 5174
```

- 新增 `--host` 参数和 `ATD_CONSOLE_HOST`；默认仍是 `127.0.0.1`。
- `ATD_CONSOLE_STATE_DIR` 指定链接与审批状态目录，默认 `~/.atd-console`；
  该目录需要持久化并做备份（丢状态会丢未使用链接和未签署审批，已签 artifact 不受影响）。
- 反向代理终止 TLS；控制台只监听内网。
- TP 侧注册的回调地址：`${ATD_CONSOLE_PUBLIC_URL}/api/auth/callback`。
- `console.json` 仍用于实例管理；OAuth 模式下其中的 token 不参与 API 认证。
- 启动时打印认证模式（`oauth`/`token`）和公开地址，不打印 secret。

## 11. API 变更汇总

| 方法 | 路径 | 认证 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/auth/login` | 公开 | 302 到 TP |
| GET | `/api/auth/callback` | 公开 | 建会话 |
| GET | `/api/auth/me` | 会话/公开 | 当前用户或 `authenticated:false` |
| POST | `/api/auth/logout` | 会话 | 退出 |
| POST | `/api/runs/:p/:r/waivers/:waiverId/links` | 会话 | 生成 `k` 条一次性链接，返回 `links[]` |
| DELETE | `/api/runs/:p/:r/waivers/:waiverId/links` | 会话 | 撤销该豁免的 active 链接（可选） |
| POST | `/api/runs/:p/:r/waivers/:waiverId/approvals/reset` | 会话 | 清空审批并撤销未用链接（审计） |
| POST | `/api/runs/:p/:r/gates/G4/run` | 会话 | 用服务端密钥重跑 G4（A8 重跑后使用） |
| GET | `/api/runs/:p/:r/waivers` | 会话 | 返回值增加每条豁免的 `approvalStatus`、`approvals`、`activeLinkCount`、`requiredApprovers`（不含 token） |
| GET | `/api/waiver-links/:token` | 会话 | 链接摘要与审批状态 |
| POST | `/api/waiver-links/:token/approve` | 会话 | 记录审批，必要时签署并跑 G4 |

- 所有写接口继续经过 `assertJsonWrite` 和 `runDirFor` 路径校验。
- 公开路由仅限 `/api/auth/*` 和 `/api/health`。

## 12. 前端变更

- **认证**：新增 auth store；启动时 `/api/auth/me`；401 跳登录；侧边栏显示用户与退出。
- **豁免页**：
  - 每条待签豁免增加「生成审批链接」（CRITICAL 一次返回两条）和「复制链接」；
  - 显示豁免级审批状态（`none/partial/signed/error`）、已审批人和剩余人数，
    以及链接的 `active/used/expired/revoked` 状态；
  - `error` 时显示 `last_error`，提供「重置审批」按钮（二次确认 + 审计提示）；
  - 签署成功后就地刷新运行详情；G4 未通过时展示阻塞项，并提供「重新检查 G4」按钮；
  - 保留现有“终端命令”说明作为 token 模式/控制台不可用时的降级路径；
  - token 模式下隐藏链接按钮，只显示命令提示。
- **审批页** `/waiver/:token`：
  - 独立布局，不显示侧边栏；
  - 豁免摘要 + 审批人身份 + 二次确认；
  - 结果页：`pending_approval`（等待下一位）、`signed`、`signed_gate_failed`、`sign_failed`；
  - 错误页：404 / 410 / 401。
- **设置页**：显示认证模式、当前用户、公开地址；不显示 secret。
- token 模式界面保持不变。

## 13. 涉及改动（实现参考）

- `console/src/config.ts`、`console/src/args.ts`、`console/src/main.ts`：认证模式、`--host`、OAuth/公开地址配置。
- `console/src/auth.ts`：模式分支与会话校验。
- 新增 `console/src/tpAuth.ts`（OAuth 流程）、`console/src/sessions.ts`（会话存储）。
- 新增 `console/src/routes/auth.ts`。
- 新增 `console/src/routes/waiverLinks.ts`、`console/src/waiverLinks.ts`（链接与审批状态存储、白名单校验）。
- `console/src/runWaivers.ts`：链接状态、身份、签署入口、重置与 G4 重跑视图。
- 新增 `console/src/gateWatcher.ts`：A8 刷新检测、G4 重跑、标记持久化与重启恢复。
- `console/src/toolPlane.ts`：`approveWaiver`、`checkCoverage`、`checkGate`、
  `--operator`/`--by` 透传；spawn 默认剥离 `ATD_LEDGER_KEY`，仅三个调用注入。
- `console/src/app.ts`：把 `WorkspaceManager` 传入豁免链接路由。
- `tools/atd/cli.ts`：`approve-waiver --operator`、`submit-review --by`、
  `wait-for-event` / `wait-for-gate`。
- 新增 `tools/atd/wait.ts`：轮询 `logs/audit.jsonl` 与 `gates/<gate>.json`，
  支持超时和事件过滤；只读，不影响运行锁。
- `packaging/claude-code/commands/*.md`：把“结束本轮，不要轮询”改为
  “启动后台等待任务后结束本轮”，并保留手动“继续”的降级说明。
- `console/web/src/api/client.ts`、`console/web/src/app/*`、`console/web/src/features/run/*`：
  登录态、豁免链接 UI、审批页。
- `console/README.md`、`docs/usage.md`：部署与使用说明。
- 测试：
  - `console/test/auth.test.ts`（mock TP OAuth：state、回调、会话、401、开放重定向）；
  - `console/test/waiver-links.test.ts`（生成、批量、过期、单次、轮换、CRITICAL 双人、
    重复审批 409、签署失败与重置、token 模式 409、`run_dir` 白名单）；
  - `console/test/toolplane.test.ts` 或现有等价测试：默认剥离 `ATD_LEDGER_KEY`，
    `approve-waiver`/`check-coverage`/`check-gate G4` 注入；
  - `console/test/gate-watcher.test.ts`：哈希变化触发重跑、G4 通过后停止、超时、
    重启恢复、同一运行去重；
  - `console/test/waivers.test.ts` 扩展；
  - `tools/atd/tests/test_cli.test.ts`（`--operator`/`--by`）；
  - `tools/atd/tests/test_wait.test.ts`（事件到达、超时、无关事件、从当前偏移开始、
    gate pass 匹配）。

## 14. 已知限制与后续

1. **工作区仍是实例级**：共享控制台中一个人切换工作区会影响所有人。
   v1 建议一个控制台实例服务一个产品根；每用户工作区需要请求级 `config.root` 重构，后续再做。
2. **单实例**：链接状态和控制台状态目录是本机文件；多实例部署需要共享状态或粘性路由。
3. **角色/审批人名单**：本期不做；后续可在 TP 返回角色后加白名单，不影响链接与审计结构。
4. **链接发送**：本期手工复制；后续可接 IM/邮件通知。
5. **会话重启丢失**：进程重启后重新扫码；后续可换持久会话存储。
6. **非对称签名**：如需让代理无密钥验签，可改为 Ed25519 公钥验签；本期不换。
7. **唤醒依赖共享 run 目录和宿主后台任务**：Agent 本机必须挂载控制台读取的同一份
   `productRoot/.atd`；DSH v1 的后台任务/超时语义尚未验证；会话关闭后仍需手动继续。

## 15. 验收标准

1. OAuth 模式未登录访问任意 `/api/*`（除 health/auth）返回 401；浏览器自动跳 TP 登录，回调后回到原页面。
2. token 模式行为与现有测试完全一致；未配置 OAuth 时不出现登录跳转。
3. OAuth 模式下生成豁免链接后，链接可在另一台机器打开；未登录先登录，登录后看到豁免摘要。
4. 审批成功后：`artifacts/coverage-waiver.json` 出现该 waiver，`approved_by` 为审批人 TP 显示名，签名可被现有 `verify_waiver` 验证。
5. 控制台随后执行 `check-coverage` 与 G4 并写出 `gates/G4.json`；G4 因 A8 评审过期等原因失败时页面展示阻塞项，并可在 A8 重跑后点「重新检查 G4」通过。
6. 同一链接第二次使用返回 410；过期返回 410；重新生成后旧链接失效；未知 token 返回 404；移除工作区后链接返回 410。
7. CRITICAL 豁免：一次生成两条链接；第一位审批返回 `pending_approval`；第二位不同 TP 用户审批后签名；同一用户第二次审批返回 409；签署失败后「重置审批」可清空并重新生成。
8. 审计 `waiver-approvals.jsonl` 每次动作都有记录，包含 TP ID、时间、link_id、结果；不含原始 token 和密钥。
9. OAuth 模式下携带 `x-atd-token` 仍返回 401；token 模式下链接端点返回 `409 link_requires_oauth`。
10. 反向代理 + HTTPS 下 Cookie 带 `Secure`，Origin 校验通过，SSE 正常。
11. 控制台子进程默认拿不到 `ATD_LEDGER_KEY`；只有 `approve-waiver`、`check-coverage`、`check-gate G4` 三个调用能拿到。
12. 控制台代码与 CLI 测试全绿；新增测试覆盖上述场景。
13. 后台 `atd wait-for-event` 在 `waiver_approved` 落盘后退出 0；超时退出 2；
    无关事件不误唤醒；Agent 被唤醒后能读到 `coverage-waiver.json` 与门禁结果。
14. A8 刷新（`review-report.json` 哈希变化）后 watcher 自动重跑
    `check-coverage` + G4；G4 pass 后停止；控制台重启后恢复；24 小时过期。

## 16. 风险

- **信任迁移**：密钥从“独立操作员终端”移到“控制台服务进程”，控制台运营者理论上可以绕过人工审批直接签名。缓解：专用服务账号、密钥文件权限、审计日志、控制台不暴露密钥接口；这是用户明确选择的取舍。
- **链接转发**：持有链接的任何 TP 用户都能批。缓解：一次性、短 TTL、重新生成即撤销、审计可追溯到具体 TP 用户。
- **显示名冲突**：`approved_by` 用显示名，可能与现有 `residual_risk_owner`/设计者字段重名或误判；审计用稳定 ID 兜底。若 TP 显示名不稳定，可改为 `name (id)` 格式，但需同步调整职责分离检查。
- **TP 接口细节未知**：端点、scope、userinfo 字段名、是否支持 PKCE 需按 TP 文档落地；设计用配置项隔离。
- **工作区全局状态**：共享实例切换工作区会影响他人（见 §14）。
- **G4 耦合**：控制台必须在签署后跑 G4；若控制台在签署后崩溃，豁免已签但 G4 未写，需要重新触发门禁（页面提供“重跑 G4”按钮更稳妥，可纳入实现）。

## 17. 需要用户确认的调用（我的默认值）

1. 链接默认 48 小时（`ATD_WAIVER_LINK_TTL_HOURS=48`）。
2. `approved_by` 写 TP 显示名；审计另存 TP 稳定 ID。
3. 保留职责分离检查；同名冲突时拒绝并提示换人。
4. 评审提交也写 TP 身份（`submitted_by`/`approved_by`）。
5. v1 一个控制台实例服务一个产品根，工作区切换仍是全局状态。
6. 签署成功后自动跑 `check-coverage` 与 G4；A8 重跑仍由流水线代理完成，控制台提供
   「重新检查 G4」按钮；G4 失败不回滚签名。
7. token 模式不提供链接审批（`409 link_requires_oauth`），保留现有命令提示。
8. 签署失败后必须显式「重置审批」才能重新生成链接；审批状态存控制台状态目录。
9. 控制台子进程默认剥离 `ATD_LEDGER_KEY`，仅签署/覆盖/门禁三个调用注入。
10. 会话唤醒采用方案 A：本机后台等待共享 run 目录的落盘事件；run 目录不共享时
    切换到方案 B（控制台长轮询 + 每运行只读 token）。
11. 保留 HMAC，不切非对称；签署后注册 G4 watcher，A8 刷新后自动重跑
    `check-coverage` + G4；「重新检查 G4」按钮保留为兜底。

---

## 附录 A：非对称签名（Ed25519）备选方案

### A.1 范围

只替换**覆盖豁免**的签名算法；生命周期台账的 `artifacts_signature`（`run.json`）
继续使用现有 HMAC + `ATD_LEDGER_KEY`，不在本次范围。原因是 G4/`check-coverage`
验签的痛点集中在豁免；生命周期签名由 `verify-lifecycle` 单独校验，和 G4 无耦合。

### A.2 算法与格式

- 私钥：Ed25519 PEM，保存在控制台服务端（`0600`），不离开控制台。
- 公钥：可分发给流水线代理、提交到仓库或放共享配置；公钥泄露不影响签名安全。
- 签名格式：`ed25519:<key_id>:<base64>`，例如 `ed25519:2026-12:<64-byte-base64>`。
  `key_id` 只用于轮换和选公钥，不是秘密。
- 签名载荷保持不变：仍是 `waiver.ts` 的 `_signaturePayload` canonical JSON；
  只换密码学原语，不改变被签内容。
- 保留 `hmac-sha256:<hex>` 的**验证**兼容；新签名一律用 Ed25519。

### A.3 配置

| 角色 | 变量 | 说明 |
| --- | --- | --- |
| 控制台 | `ATD_WAIVER_PRIVATE_KEY_FILE` | Ed25519 私钥 PEM 路径（`0600`） |
| 控制台 | `ATD_WAIVER_KEY_ID` | 当前签名 key id，默认 `default` |
| 控制台 | `ATD_LEDGER_KEY` | 可选，仅用于验证历史 HMAC 豁免 |
| 代理/校验方 | `ATD_WAIVER_PUBLIC_KEY_FILE` | 公钥 PEM 路径；或 |
| 代理/校验方 | `ATD_WAIVER_PUBLIC_KEY` | 公钥 PEM 字符串 |
| 代理/校验方 | `ATD_WAIVER_KEY_ID` | 期望的 key id；不匹配则拒绝 |

- 公钥可以提交到产品仓库（如 `config/waiver-signing.pub.pem`），代理启动即能验签。
- 轮换：新增 key id + 公钥，旧 key id 的公钥保留在一个信任目录中；
  v1 可只支持单 key id，轮换时保留旧公钥文件。

### A.4 代码改动

| 文件 | 改动 | 量级 |
| --- | --- | --- |
| `tools/atd/waiver.ts` | 增加 Ed25519 签名/验签、key id 解析、双算法分支；保留 `key` 参数作为 HMAC 兼容别名 | ~100 行 |
| 新增 `tools/atd/waiver_keys.ts` | 从 env/文件加载私钥/公钥、格式校验、错误信息 | ~60 行 |
| `tools/atd/cli.ts` | `approve-waiver` 优先用私钥；`check-coverage`/`check-gate` 优先用公钥；help/错误文案 | ~50 行 |
| `tools/atd/gate.ts` | 4 处 `verify_waiver` 调用改用统一 verifier 解析 | ~10 行 |
| `tools/atd/automation_coverage.ts` | 同上 | ~10 行 |
| `tools/atd/rules.ts` | 签名格式正则接受 `ed25519:<key_id>:<base64>` | ~5 行 |
| `schemas/coverage-waiver.schema.json` | 不需要改（`signature` 只要求非空字符串） | 0 |
| `console/src/config.ts` | 新配置项；`ledgerKey` 变为可选 | ~15 行 |
| `console/src/toolPlane.ts` | `approve-waiver` 注入私钥；`check-coverage`/`check-gate` 注入公钥；默认剥离所有密钥 | ~20 行 |
| `console/src/runWaivers.ts` | 命令说明、状态文案改为公钥/私钥口径 | ~20 行 |
| 文档 | `docs/usage.md`、`console/README.md`、`packaging/claude-code/commands/*.md`、`skills/atd-pipeline/SKILL.md` 等豁免段落 | ~10 处小改 |
| 测试 | 新增 `test_waiver_ed25519.test.ts`；补 gate/CLI/console 的混合算法用例；保留现有 HMAC 用例 | ~150-250 行 |

### A.5 兼容与迁移

- `verify_waiver` 根据签名前缀选择算法：
  - `ed25519:` → 用公钥验签；
  - `hmac-sha256:` → 用 `ATD_LEDGER_KEY` 验签；
  - 两者都缺失 → 返回“无法验签”，保持 fail closed。
- 新签署的豁免一律 Ed25519；历史 HMAC 豁免继续可验证，不做强制重签。
- 如需把历史豁免迁到 Ed25519，可另做一次性 `re-sign-waiver` 工具（用旧 HMAC 密钥验证后
  重签）；本期不做。
- 同一运行里混有 HMAC 和 Ed25519 豁免时，校验方需要同时配置公钥和旧 HMAC 密钥。

### A.6 对流程的影响

**收益**：

- 代理只需要公钥就能运行 `check-coverage` 和 `check-gate G4`，不再依赖控制台持钥，
  G4 可以由代理在 A8 重跑后自动执行；
- 公钥可提交、可分发给任意校验方，不再分发共享密钥；
- 控制台可以只签署，不必承担 G4 执行；也可以保留一次预览执行。

**仍然不能解决的**：

- 共享控制台无法唤醒用户本机的 Agent 会话；A8 重跑仍需要用户回会话说“继续”
  （或未来做 Agent 侧轮询/队列）；
- 私钥仍在控制台服务端，控制台运营者理论上仍可绕过人工审批签名（与 HMAC 相同的
  信任迁移），但审计和权限边界不变。

### A.7 工作量与风险

- 预计 **1.5–2.5 个工作日**（含测试与文档），核心代码改动约 250–300 行，
  测试 150–250 行；不是重构，只替换密码学原语和密钥加载。
- 主要风险：
  1. 双算法分支的兼容性 bug（用现有 HMAC 测试 + 新 Ed25519 测试覆盖）；
  2. 公钥分发/轮换没有信任目录会变成“换 key 就验不过”；
  3. 私钥文件权限和备份；丢失私钥无法补签，需要重新生成 key id 并更新校验方；
  4. 规则/文档里散落的 `hmac-sha256` 假设需要一次全量搜索确认。

### A.8 建议

**本期决定：不采用非对称签名**，保留 HMAC + 控制台 G4 watcher（D15）。
附录 A 保留作为后续选项，当需要 Agent 完全自主验签、或不想让控制台持有验签密钥时再启用。

- 如果目标是**让代理在 A8 重跑后自己跑 G4、彻底移除控制台在门禁链上的关键路径**：
  值得做，建议现在就纳入设计，避免先做 HMAC 版再迁移。
- 如果目标只是**免去终端敲命令**：当前 HMAC + 控制台自动跑 `check-coverage`/G4
  已经够用，非对称签名属于额外收益，可以后置。

---

## 附录 B：共享控制台如何唤醒本机 Agent

### B.1 问题定义

共享控制台在服务器上，Agent 在开发者本机。控制台持有的是**自己的**进程环境，
拿不到 Agent 本机的：

- `CLAUDE_CODE_MESSAGING_SOCKET`
- `CLAUDE_CODE_MESSAGING_TOKEN`

所以现有 `notifySession`（`tools/atd/notify.ts`）只能在“控制台从会话的 Bash 启动、
继承 socket”时工作；共享部署下必然失败。现有决策/评审设计也明确把“外部唤醒”
列为未验证项（`docs/superpowers/specs/2026-12-05-atd-decision-loop-design.md` §5.8、
Phase 2/3）。

另一个约束：**会话完全关闭后，任何方案都无法唤醒它**。能解决的是“会话仍在，
但处于空闲/等待中”的唤醒。

### B.2 方案 A：本机后台等待（推荐，前提是 run 目录共享）

前提：共享控制台和 Agent 看到的是同一份 run 目录（NFS/SMB/共享开发机挂载）。

做法：

1. 新增 CLI：
   ```bash
   atd wait-for-event --run-dir <run> --event waiver_approved \
     --waiver-id <id> --timeout 3600 --json
   ```
   - 从 `logs/audit.jsonl` 的当前偏移开始轮询（1 秒间隔）；
   - 匹配 `waiver_approved` 且包含目标 `waiver_id` 时退出 0；
   - 超时退出 2 并输出 `{"status":"timeout"}`；
   - 可选 `wait-for-gate --gate G4 --expect pass`，等待控制台写出的
     `gates/G4.json` 变成 pass。
2. Agent 在让用户去审批后，用宿主提供的**后台任务**启动这个命令，然后结束本轮：
   - Claude Code：Bash 工具的 `run_in_background`；命令退出时宿主会重新调用 Agent，
     Agent 读取输出继续（这正是日志里说的 “re-invokes you when it exits”）；
   - DSH：如果工具调用支持阻塞/后台，同样可用；否则先保留手动“继续”。
3. 事件完全由共享 run 目录携带，控制台不需要知道 Agent 的 socket、不需要新端口、
   不需要新服务。

优点：改动最小（一个 CLI + 命令文档），无入站网络，无新常驻进程。
缺点：依赖共享文件系统；依赖宿主支持后台任务退出回调；会话关闭则失效。

### B.3 方案 B：控制台长轮询 + 每运行令牌（run 目录不共享时）

前提：Agent 能访问控制台内网地址，但看不到控制台的 run 目录。

做法：

1. 控制台新增只读、面向上游 Agent 的端点：
   ```text
   GET /api/agent/runs/:runId/events?after=<seq>&wait=30
   ```
   - 长轮询，返回该运行新的 `waiver_approved` / `gate_updated` 事件；
   - 无新事件时挂起 30 秒后返回空。
2. 每个运行生成一个**只读 agent token**（32 字节），存在共享 run 目录
   （`<run_dir>/.agent-token`，`0600`），或由启动命令注入；控制台校验 token 与 run 绑定。
3. Agent 后台运行：
   ```bash
   atd wait-remote --console-url <url> --run-dir <run> \
     --event waiver_approved --timeout 3600
   ```
   内部读取 run 目录里的 token，长轮询控制台；事件到达时退出，宿主重新调用 Agent。

优点：不要求共享文件系统；仍然无入站端口。
缺点：新增端点、令牌和长轮询；控制台重启会断开；令牌需要轮换/撤销。

### B.4 方案 C：本机桥接 daemon（需要跨运行、跨会话的常驻唤醒）

前提：希望“控制台一有事件就能唤醒本机任意会话”，不依赖 Agent 主动等待。

做法：

1. 本机常驻 `atd-bridge` 进程（由插件/系统服务启动），持有本机 inbox socket
   或会话注册表；
2. 通过 HTTPS/SSE/WebSocket **出站**连接共享控制台；
3. 首次用 TP OAuth Device Flow 或一次性配对码绑定用户/设备，控制台发放可撤销的
   bridge token；
4. 控制台按用户推送事件；bridge 通过 `notifySession` 向对应会话注入“继续”。

优点：会话空闲也能唤醒；不要求共享文件系统；无入站端口。
缺点：新增常驻进程、配对/令牌/路由、跨平台安装；工作量最大。
另外仍无法唤醒已关闭的会话；只是把“需要手动继续”降到最低。

### B.5 方案 D：TP / IM 通知（兜底，唤醒的是人）

控制台通过 TP 提供的消息接口（若有）给用户发一条“豁免已签署，请回会话继续”的
通知，附带运行链接。人点开后再回会话。

优点：实现简单，跨网络最稳。
缺点：仍是人工动作；适合作为 A/B/C 都不可用时的兜底。

### B.6 对比

| 方案 | 会话空闲可唤醒 | 会话关闭可唤醒 | 需要共享 FS | 新增长驻进程 | 新入站端口 | 工作量 |
| --- | --- | --- | --- | --- | --- | --- |
| A 本机后台等待 | 是（宿主支持后台任务） | 否 | 是 | 否 | 否 | 0.5–1 人天 |
| B 控制台长轮询 | 是 | 否 | 否 | 否 | 否 | 1.5–2 人天 |
| C 本机桥接 daemon | 是 | 否 | 否 | 是 | 否 | 2–4 人天 |
| D TP/IM 通知 | 否（唤醒人） | 否 | 否 | 否 | 否 | 0.5–1 人天 |

### B.7 推荐

1. **已选定方案 A**：Agent 和共享控制台看到同一份 run 目录；用本机后台等待落盘事件，
   成本最低，符合现有“事件落盘 + 代理读记录”架构。
2. run 目录不共享时切换到**方案 B**；两者保留，按部署形态选择。
3. 需要“随时唤醒任意本机会话”再上**方案 C**；本期不做。
4. 任何方案都保留**方案 D / 手动“继续”**作为兜底，并在控制台文案里明确
   `notified` 状态。

### B.8 部署事实（已确认）

- 已确认 Agent 本机挂载共享控制台读取的同一个 `productRoot/.atd`，因此本期采用方案 A。
- 仍需在实现时验证：宿主（Claude Code / DSH）后台任务退出后是否重新调用 Agent；
  Claude Code 的 Bash 后台任务支持，DSH 待验证。
- 会话关闭后 A/B/C 都无法唤醒，只能靠 D（通知人）或下次打开会话时读取事件。
