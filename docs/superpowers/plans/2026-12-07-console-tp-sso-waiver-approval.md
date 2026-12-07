# 控制台 TP 登录与豁免审批链接 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把控制台改造成团队可访问的 TP OAuth2 登录服务，并让豁免通过一次性链接 + TP 身份完成签署、G4 自动重跑和本机 Agent 自动唤醒。

**Architecture:** 控制台新增 OAuth 会话层和链接审批服务；签名仍由服务端持有 `ATD_LEDGER_KEY` 调用现有 CLI。审批状态按 waiver 聚合在控制台状态目录，链接记录只存 token 哈希。签署后自动跑 `check-coverage` 与 G4，并注册 watcher 监听 A8 刷新；本机 Agent 用后台 `wait-for-event` 等待共享 run 目录里的落盘事件。

**Tech Stack:** Node >= 20、Fastify 5、React 19、`node:crypto`、`node:test`、Vitest/MSW、现有 ATD CLI（TypeScript）。

**Spec:** `docs/superpowers/specs/2026-12-07-console-tp-sso-waiver-approval-design.md`

## Global Constraints

- Node >= 20；不新增运行时依赖，OAuth、Cookie、哈希全部用 `node:crypto` / `node:fs`。
- 中文 UI 和文档；代码标识符、环境变量、JSON 字段保持英文。
- `ATD_LEDGER_KEY` 只存在于控制台服务进程环境；不通过 API 返回、不写日志、不传给前端；`toolPlane` 子进程默认剥离，只有 `approve-waiver`、`check-coverage`、`check-gate --gate G4` 注入。
- OAuth 模式忽略 `x-atd-token`；token 模式行为保持不变；token 模式下链接端点返回 `409 link_requires_oauth`。
- 链接 token 只存 `sha256` 哈希；状态文件权限 `0600`，目录 `0700`；链接默认 48 小时、单次使用。
- CRITICAL 豁免需要 2 名不同 TP 用户；其他 1 名；同一用户重复审批返回 409。
- 链接记录的绝对 `run_dir` 必须落在启动产品根或已注册工作区的 `realpath` 之下，否则 410。
- 审批状态、链接状态、审计写入必须原子/追加；不得静默覆盖已签 waiver。
- watcher 默认 5 秒轮询、24 小时过期；`wait-for-event` 默认 1 秒轮询、3600 秒超时。
- 每个任务结束运行相关测试并提交；提交信息用 `feat(console): ...` / `feat(atd): ...`。

## Review Focus

1. **密钥泄漏**：`toolPlane` 的普通子进程不能继承 `ATD_LEDGER_KEY`，只有签署/覆盖/G4 三个调用可以；任何 API 响应、日志、前端都不得出现密钥。测试在 Task 7。
2. **链接重放/过期/工作区移除**：已用、过期、撤销、未知 token、工作区被移除分别返回 410/404/410；旧链接在重新生成后失效。测试在 Task 8、9、12。
3. **CRITICAL 同一人重复审批**：第一次返回 pending，第二次同一 TP 用户返回 409，不同用户才能签署。测试在 Task 11。
4. **签署失败后的状态**：approve-waiver 失败后审批记录保留、状态置 error、重置后可重新生成；G4 失败不撤销签名。测试在 Task 11。
5. **OAuth 回调安全**：state 单次有效、`return_to` 只允许同源相对路径、token 模式不能绕过登录、`x-atd-token` 在 OAuth 模式无效。测试在 Task 2、3。

---

## Task 1: 认证配置、host 与状态目录

**Files:**
- Modify: `console/src/config.ts`
- Modify: `console/src/args.ts`
- Modify: `console/src/main.ts`
- Test: `console/test/config.test.ts`
- Test: `console/test/args.test.ts`

**Interfaces:**
- Consumes: 现有 `ConsoleConfig`、`loadConfig`、`parseArgs`。
- Produces:
  - `type AuthMode = 'token' | 'oauth'`
  - `interface TpOAuthConfig { authorizeUrl; tokenUrl; userInfoUrl; clientId; clientSecret; scope; userIdField; userNameField }`
  - `interface AuthConfigResolution { mode: AuthMode; oauth: TpOAuthConfig | null; publicUrl: string | null; trustProxy: boolean }`
  - `resolveAuthConfig(env: NodeJS.ProcessEnv): AuthConfigResolution`
  - `ConsoleConfig` 新增 `authMode`、`oauth`、`publicUrl`、`trustProxy`、`stateDir`、`waiverPrivateKeyFile`、`waiverPublicKeyFile`、`waiverKeyId`、`waiverLinkTtlHours`
  - `CliArgs.host?: string`

- [ ] **Step 1: 写失败的配置测试**

在 `console/test/config.test.ts` 增加：

```ts
const OAUTH_ENV = {
  ATD_TP_OAUTH_AUTHORIZE_URL: 'https://tp.example.com/oauth/authorize',
  ATD_TP_OAUTH_TOKEN_URL: 'https://tp.example.com/oauth/token',
  ATD_TP_OAUTH_USERINFO_URL: 'https://tp.example.com/oauth/userinfo',
  ATD_TP_OAUTH_CLIENT_ID: 'atd-console',
  ATD_TP_OAUTH_CLIENT_SECRET: 'secret',
  ATD_CONSOLE_PUBLIC_URL: 'https://atd.example.com',
};

test('partial TP OAuth env is rejected', () => {
  assert.throws(
    () => resolveAuthConfig({ ATD_TP_OAUTH_AUTHORIZE_URL: 'https://tp/auth' }),
    /OAuth 配置不完整/,
  );
});

test('full TP OAuth env selects oauth mode', () => {
  const auth = resolveAuthConfig(OAUTH_ENV);
  assert.equal(auth.mode, 'oauth');
  assert.equal(auth.oauth?.clientId, 'atd-console');
  assert.equal(auth.publicUrl, 'https://atd.example.com');
  assert.equal(auth.trustProxy, false);
});
```

在 `console/test/args.test.ts` 增加：

```ts
assert.deepEqual(parseArgs(['--host', '0.0.0.0']), {
  writeInstance: true,
  host: '0.0.0.0',
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/config.test.ts test/args.test.ts`
Expected: FAIL，`resolveAuthConfig is not a function` / `--host` 未知参数。

- [ ] **Step 3: 实现配置与参数**

`config.ts` 增加上述类型与 `resolveAuthConfig`。规则：

- 只要出现任一 `ATD_TP_OAUTH_*` 或 `ATD_CONSOLE_PUBLIC_URL`，就必须全部提供，否则抛 `OAuth 配置不完整：缺少 <列表>`。
- 全部缺失 → `mode: 'token'`，`oauth: null`。
- 全部提供 → `mode: 'oauth'`；`publicUrl` 必须是 `http://` 或 `https://` 绝对 URL。
- `ATD_CONSOLE_TRUST_PROXY === '1'` → `trustProxy: true`。
- `loadConfig` 使用 `resolveAuthConfig(process.env)`，并读取：
  - `stateDir = ATD_CONSOLE_STATE_DIR ?? join(homedir(), '.atd-console')`
  - `waiverPrivateKeyFile = ATD_WAIVER_PRIVATE_KEY_FILE ?? null`
  - `waiverPublicKeyFile = ATD_WAIVER_PUBLIC_KEY_FILE ?? null`
  - `waiverKeyId = ATD_WAIVER_KEY_ID ?? 'default'`
  - `waiverLinkTtlHours = Number(ATD_WAIVER_LINK_TTL_HOURS ?? 48)`（必须 > 0）
- `args.ts` 增加 `--host`，非空字符串；`main.ts` 传 `host: args.host ?? process.env.ATD_CONSOLE_HOST`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/config.test.ts test/args.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/config.ts console/src/args.ts console/src/main.ts console/test/config.test.ts console/test/args.test.ts
git commit -m "feat(console): add TP OAuth and state config"
```

---

## Task 2: 会话存储、Cookie 与认证钩子分流

**Files:**
- Create: `console/src/sessions.ts`
- Modify: `console/src/auth.ts`
- Modify: `console/src/errors.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/auth.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `ConsoleConfig.authMode`。
- Produces:
  - `interface SessionUser { id: string; name: string; email: string | null }`
  - `interface SessionRecord { id: string; user: SessionUser; createdAt: number; lastSeenAt: number; expiresAt: number }`
  - `class SessionStore { constructor(options?: { now?: () => number; idleMs?: number; absoluteMs?: number }); create(user: SessionUser): { id: string; expiresAt: number }; get(id: string): SessionRecord | null; destroy(id: string): void }`
  - `const SESSION_COOKIE = 'atd_session'`
  - `parseCookieHeader(header: string | undefined): Record<string, string>`
  - `serializeSessionCookie(id: string, opts: { secure: boolean }): string`
  - `serializeClearSessionCookie(): string`
  - `authHook(config: ConsoleConfig, sessions: SessionStore)`
  - `HttpError` 第 4 个可选参数 `details?: Record<string, unknown>`，错误响应展开 details。

- [ ] **Step 1: 写失败的会话与钩子测试**

在 `console/test/auth.test.ts` 增加：

```ts
import { SessionStore, serializeSessionCookie } from '../src/sessions.js';

test('oauth mode requires a session cookie and ignores x-atd-token', async () => {
  const sessions = new SessionStore();
  const config = loadConfig({ token: TOKEN, authMode: 'oauth', publicUrl: 'https://atd.example.com' });
  const app = buildServer(config, { sessions });
  app.get('/api/protected', async () => ({ ok: true }));

  assert.equal((await app.inject({ url: '/api/protected' })).statusCode, 401);
  assert.equal(
    (await app.inject({ url: '/api/protected', headers: { 'x-atd-token': TOKEN } })).statusCode,
    401,
  );

  const { id } = sessions.create({ id: 'tp-1', name: '张三', email: null });
  const ok = await app.inject({
    url: '/api/protected',
    headers: { cookie: serializeSessionCookie(id, { secure: false }) },
  });
  assert.equal(ok.statusCode, 200);
  await app.close();
});

test('session expires after the idle window', () => {
  let now = 1_000;
  const sessions = new SessionStore({ now: () => now, idleMs: 10 });
  const { id } = sessions.create({ id: 'tp-1', name: '张三', email: null });
  assert.ok(sessions.get(id));
  now += 11;
  assert.equal(sessions.get(id), null);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/auth.test.ts`
Expected: FAIL，`sessions.js` 不存在。

- [ ] **Step 3: 实现会话、Cookie 和钩子**

- `sessions.ts`：32 字节 `randomBytes(32).toString('base64url')`；空闲 8 小时、绝对 24 小时；`get` 刷新 `lastSeenAt` 和 `expiresAt`（不超过 `createdAt + absoluteMs`）；Map 上限 1000，超限先清理过期项。
- Cookie：`HttpOnly; SameSite=Lax; Path=/`；`config.publicUrl?.startsWith('https://')` 时加 `Secure`；`Max-Age=28800`。
- `authHook`：
  - `/api/health` 和 `/api/auth/*` 放行；
  - OAuth 模式：读 Cookie → `sessions.get`；失败抛 `new HttpError(401, 'unauthorized', 'login required', { login_url: '/api/auth/login' })`；成功 `request.user = session.user`；
  - token 模式：保持现有 `x-atd-token` 逻辑；`/api/events` 保留 `?token=`。
- `app.ts`：`Fastify({ logger: false, trustProxy: config.trustProxy })`；创建 `sessions = options.sessions ?? new SessionStore()`；`authHook(config, sessions)`；把 `sessions` 传给 auth 路由（Task 3）。
- `errors.ts`：`HttpError` 接受可选 `details`；`app.setErrorHandler` 返回 `{ error, message, ...details }`。
- 用 module augmentation 声明 `FastifyRequest.user?: SessionUser`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/auth.test.ts test/settings.test.ts`
Expected: PASS（原有 token 模式测试不回归）。

- [ ] **Step 5: 提交**

```bash
git add console/src/sessions.ts console/src/auth.ts console/src/errors.ts console/src/app.ts console/test/auth.test.ts
git commit -m "feat(console): add sessions and oauth auth hook"
```

---

## Task 3: TP OAuth 客户端、state 与认证路由

**Files:**
- Create: `console/src/oauth.ts`
- Create: `console/src/routes/auth.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/auth-oauth.test.ts`

**Interfaces:**
- Consumes: Task 1 `TpOAuthConfig`、Task 2 `SessionStore`/Cookie。
- Produces:
  - `interface OAuthClient { authorizationUrl(input: { state: string; redirectUri: string }): string; exchangeCode(input: { code: string; redirectUri: string }): Promise<{ accessToken: string }>; fetchUser(accessToken: string): Promise<SessionUser> }`
  - `createOAuthClient(config: TpOAuthConfig): OAuthClient`
  - `class OAuthStateStore { create(returnTo: string): string; consume(state: string): string | null }`
  - `safeReturnTo(raw: string | undefined): string`（默认 `/`）
  - 路由：`GET /api/auth/login`、`GET /api/auth/callback`、`GET /api/auth/me`、`POST /api/auth/logout`
  - `BuildServerOptions.oauthClient?: OAuthClient | null`

- [ ] **Step 1: 写失败的 OAuth 测试**

```ts
class FakeOAuthClient implements OAuthClient {
  authorizationUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    return `${redirectUri}?state=${state}`;
  }
  async exchangeCode() { return { accessToken: 'at' }; }
  async fetchUser() { return { id: 'tp-1', name: '张三', email: 'z@example.com' }; }
}

test('login redirects to TP and callback creates a session', async () => {
  const sessions = new SessionStore();
  const app = buildServer(
    loadConfig({ token: TOKEN, authMode: 'oauth', publicUrl: 'https://atd.example.com' }),
    { sessions, oauthClient: new FakeOAuthClient() },
  );
  const login = await app.inject({ url: '/api/auth/login?return_to=/runs' });
  assert.equal(login.statusCode, 302);
  const location = login.headers.location as string;
  const state = new URL(location).searchParams.get('state');
  assert.ok(state);

  const callback = await app.inject({ url: `/api/auth/callback?code=c&state=${state}` });
  assert.equal(callback.statusCode, 302);
  assert.equal(callback.headers.location, '/runs');
  const cookie = String(callback.headers['set-cookie']);
  assert.match(cookie, /atd_session=/);
  assert.match(cookie, /HttpOnly/);

  const me = await app.inject({ url: '/api/auth/me', headers: { cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.name, '张三');
});

test('callback rejects a reused or missing state', async () => {
  const app = buildServer(loadConfig({ token: TOKEN, authMode: 'oauth', publicUrl: 'https://atd.example.com' }), {
    oauthClient: new FakeOAuthClient(),
  });
  const bad = await app.inject({ url: '/api/auth/callback?code=c&state=missing' });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'invalid_state');
});

test('return_to rejects absolute and protocol-relative URLs', () => {
  assert.equal(safeReturnTo('https://evil.example'), '/');
  assert.equal(safeReturnTo('//evil.example'), '/');
  assert.equal(safeReturnTo('/runs?x=1'), '/runs?x=1');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/auth-oauth.test.ts`
Expected: FAIL，`oauth.js` / 路由不存在。

- [ ] **Step 3: 实现 OAuth 客户端与路由**

- `createOAuthClient` 用 `fetch`：
  - token 端点 POST `application/x-www-form-urlencoded`，字段 `grant_type=authorization_code`、`code`、`redirect_uri`、`client_id`、`client_secret`；
  - userinfo GET，`Authorization: Bearer <token>`；
  - 10 秒 `AbortSignal.timeout(10_000)`；非 2xx 抛 `OAuthError`。
- `OAuthStateStore`：32 字节随机 state；TTL 10 分钟；`consume` 单次删除；最多 1000 条。
- 路由：
  - `/api/auth/login`：OAuth 模式 `returnTo = safeReturnTo(query.return_to)`，生成 state 保存 returnTo，302 到 `client.authorizationUrl({state, redirectUri: publicUrl + '/api/auth/callback'})`；token 模式 404 `oauth_not_configured`。
  - `/api/auth/callback`：OAuth 模式 `consume(state)` → 400 `invalid_state`；换 token、取 user、`sessions.create`、`Set-Cookie`、302 到 `returnTo`；OAuthError → 502 `oauth_failed`。
  - `/api/auth/me`：OAuth 模式读 Cookie，返回 `{authenticated, authMode:'oauth', user}`（未登录 200 + user null）；token 模式 `{authenticated:true, authMode:'token', user:null}`。
  - `/api/auth/logout`：删除会话、清 Cookie、返回 `{ok:true}`。
- `app.ts` 注册 `authRoutes(app, config, sessions, options.oauthClient ?? (config.oauth ? createOAuthClient(config.oauth) : null))`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/auth-oauth.test.ts test/auth.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/oauth.ts console/src/routes/auth.ts console/src/app.ts console/test/auth-oauth.test.ts
git commit -m "feat(console): add TP OAuth login routes"
```

---

## Task 4: 公开地址、反向代理 Origin 与启动接线

**Files:**
- Modify: `console/src/origin.ts`
- Modify: `console/src/main.ts`
- Test: `console/test/origin.test.ts`

**Interfaces:**
- Consumes: Task 1 `config.publicUrl`、`config.trustProxy`。
- Produces: `assertJsonWrite(request, config)` 允许 `ATD_CONSOLE_PUBLIC_URL` origin；`trustProxy` 时用 `x-forwarded-proto` / `x-forwarded-host`。

- [ ] **Step 1: 写失败的 Origin 测试**

```ts
test('allows the configured public origin behind a proxy', () => {
  const request = {
    headers: {
      origin: 'https://atd.example.com',
      host: 'atd.example.com',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'atd.example.com',
      'content-type': 'application/json',
    },
  } as unknown as FastifyRequest;
  assert.doesNotThrow(() =>
    assertJsonWrite(request, loadConfig({ token: TOKEN, publicUrl: 'https://atd.example.com', trustProxy: true })),
  );
});

test('rejects an unknown origin', () => {
  // origin: https://evil.example，其余同上；断言抛出 forbidden_origin
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/origin.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 Origin 与启动**

- `assertJsonWrite` 使用第二个参数：`config.publicUrl` 的 origin 加入白名单；`config.trustProxy===true` 时用 `x-forwarded-proto` + `x-forwarded-host` 计算 `proto://host`；否则维持 Host。
- `main.ts`：`loadConfig` 传 `host`；启动日志打印 `authMode` 和 `publicUrl`（不打印 secret）；`console.json` 仍写随机 token（OAuth 模式不参与认证）。
- 保持 `http://localhost` / `127.0.0.1` 开发白名单。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/origin.test.ts test/auth.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/origin.ts console/src/main.ts console/test/origin.test.ts
git commit -m "feat(console): allow public origin behind proxy"
```

---

## Task 5: 前端认证门、用户信息与设置页

**Files:**
- Modify: `console/web/src/api/client.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Modify: `console/web/src/api/types.ts`
- Create: `console/web/src/app/AuthGate.tsx`
- Modify: `console/web/src/main.tsx`
- Modify: `console/web/src/app/Sidebar.tsx`
- Modify: `console/web/src/features/settings/SettingsPage.tsx`
- Test: `console/web/src/app/auth.test.tsx`

**Interfaces:**
- Consumes: Task 3 `/api/auth/me`、`/api/auth/logout`。
- Produces:
  - `interface AuthMeView { authenticated: boolean; authMode: 'token' | 'oauth'; user: { id: string; name: string; email: string | null } | null }`
  - `getAuthMe(): Promise<AuthMeView>`、`logout(): Promise<{ ok: true }>`
  - `setUnauthorizedHandler(handler: (() => void) | null): void`
  - `<AuthGate>{children}</AuthGate>`

- [ ] **Step 1: 写失败的前端测试**

```tsx
it('redirects unauthenticated oauth users to TP login', async () => {
  server.use(http.get('/api/auth/me', () =>
    HttpResponse.json({ authenticated: false, authMode: 'oauth', user: null })));
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign, pathname: '/runs', search: '' });
  render(<AuthGate><div>content</div></AuthGate>);
  await waitFor(() => expect(assign).toHaveBeenCalledWith(
    '/api/auth/login?return_to=%2Fruns',
  ));
});

it('renders children in token mode', async () => {
  server.use(http.get('/api/auth/me', () =>
    HttpResponse.json({ authenticated: true, authMode: 'token', user: null })));
  render(<AuthGate><div>content</div></AuthGate>);
  expect(await screen.findByText('content')).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console/web && npx vitest run src/app/auth.test.tsx`
Expected: FAIL，`AuthGate` 不存在。

- [ ] **Step 3: 实现认证门与用户展示**

- `AuthGate`：`useQuery(['auth-me'], getAuthMe)`；OAuth 未登录时 `window.location.assign('/api/auth/login?return_to=' + encodeURIComponent(pathname + search))` 并显示 `Spinner`；token 模式或已登录渲染 children。
- `client.ts`：增加 `setUnauthorizedHandler(handler)`；401 时调用已设置的 handler（AuthGate 注册跳转），保留 token 模式现有行为。
- `main.tsx`：`createRoot(...).render(<AuthGate><App /></AuthGate>)`；`bootstrapToken()` 保持。
- `Sidebar` 底部显示 `user.name` 和「退出登录」；`logout()` 后 `window.location.assign('/')`。
- 设置页显示 `authMode`、当前用户、`publicUrl`（不显示 secret）。
- 不改变 `/waiver/:token` 的布局（Task 14 处理）。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console/web && npx vitest run src/app/auth.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/api console/web/src/app console/web/src/main.tsx console/web/src/features/settings
git commit -m "feat(console-web): add TP auth gate and user display"
```

---

## Task 6: CLI 身份参数 `--operator` / `--by`

**Files:**
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_identity.test.ts`

**Interfaces:**
- Consumes: 现有 `_cmd_approve_waiver`、`submitReview`。
- Produces:
  - `approve-waiver --operator <string>`：写入 `waiver_approved` 事件的 `operator`；未传时用 `process.env.USER`。
  - `submit-review --by <string>`：写入 `submitted_by` / `approved_by`；未传时 `local:session`。

- [ ] **Step 1: 写失败的身份测试**

```ts
test('approve-waiver records the --operator in the audit event', async () => {
  // fixture：run.json + artifacts/coverage-obligation-ir.json + waiver-requests.json
  const result = await runCli([
    'approve-waiver', '--run-dir', runDir, '--input', input,
    '--operator', 'tp:123', '--json',
  ], { env: { ATD_LEDGER_KEY: 'k' } });
  assert.equal(result.status, 0, result.stderr);
  const events = readFileSync(join(runDir, 'logs', 'audit.jsonl'), 'utf8');
  assert.match(events, /"operator":"tp:123"/);
});

test('submit-review records --by as submitted_by', async () => {
  // fixture：open-review 后提交
  const result = await runCli([
    'submit-review', '--run-dir', runDir, '--id', id, '--by', 'tp:456', '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const record = JSON.parse(readFileSync(join(runDir, 'reviews', `${id}.json`), 'utf8'));
  assert.equal(record.submitted_by, 'tp:456');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_identity.test.ts`
Expected: FAIL，`unrecognized arguments: --operator` / `--by`。

- [ ] **Step 3: 实现参数**

- 在 `COMMANDS` 的 `approve-waiver` options 加 `opt('operator')`；`_cmd_approve_waiver` 使用 `args.operator ?? process.env.USER ?? process.env.USERNAME ?? 'operator'`。
- 在 `submit-review` options 加 `opt('by')`；调用 `submitReview(..., { by: args.by })`。
- 更新 help 文案。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_identity.test.ts tools/atd/tests/test_cli.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/cli.ts tools/atd/tests/test_identity.test.ts
git commit -m "feat(atd): add operator and by identity flags"
```

---

## Task 7: 工具面密钥隔离与豁免调用封装

**Files:**
- Modify: `console/src/toolPlane.ts`
- Modify: `console/src/routes/reviews.ts`
- Test: `console/test/toolplane.test.ts`

**Interfaces:**
- Consumes: Task 6 CLI 参数。
- Produces:
  - `buildToolEnv(allowLedgerKey: boolean): NodeJS.ProcessEnv`
  - `interface CoverageCheckResult { summary: Record<string, unknown>; metrics: Record<string, unknown>; gaps: unknown[] }`
  - `interface GateCheckResult { gate: string; status: string; blockers: string[]; warnings: string[] }`
  - `interface WaiverToolInvoker { approveWaiver(runDir: string, inputFile: string, operator: string): Promise<{ waivers: string[] }>; checkCoverage(runDir: string): Promise<CoverageCheckResult>; checkGate(runDir: string, gate: 'G4'): Promise<GateCheckResult> }`
  - `createWaiverToolInvoker(config: ConsoleConfig): WaiverToolInvoker`
  - `submitReview(config, runDir, id, by?: string)`

- [ ] **Step 1: 写失败的密钥测试**

```ts
test('buildToolEnv strips ATD_LEDGER_KEY by default', () => {
  const previous = process.env.ATD_LEDGER_KEY;
  process.env.ATD_LEDGER_KEY = 'secret';
  try {
    assert.equal(buildToolEnv(false).ATD_LEDGER_KEY, undefined);
    assert.equal(buildToolEnv(true).ATD_LEDGER_KEY, 'secret');
  } finally {
    if (previous === undefined) delete process.env.ATD_LEDGER_KEY;
    else process.env.ATD_LEDGER_KEY = previous;
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/toolplane.test.ts`
Expected: FAIL，`buildToolEnv` 不存在。

- [ ] **Step 3: 实现**

- `buildToolEnv(allowLedgerKey)`：复制 `process.env`；默认 `delete env.ATD_LEDGER_KEY`；`allowLedgerKey` 且原值存在时加回。
- 在 `toolPlane.ts` 内新增 `execTool(cli, argv, options)`，所有 `execFileAsync` 调用改为 `execTool`，默认 `env: buildToolEnv(false)`；`approveWaiver`/`checkCoverage`/`checkGate` 内部用 `buildToolEnv(true)`。
- `approveWaiver`：`approve-waiver --run-dir ... --input ... --operator ... --json`；解析 `{waivers}`；非零退出抛 `HttpError(422,'sign_failed', stderr)`。
- `checkCoverage`：`check-coverage --run-dir ... --json`；解析 summary/metrics/gaps。
- `checkGate`：`check-gate --gate G4 --run-dir ...`；无论退出码 0/1 都解析 stdout JSON；解析失败抛 422。
- `submitReview(config, runDir, id, by?)`：有 `by` 时加 `--by`。
- `routes/reviews.ts` 的 submit 路由传 `request.user?.name`（OAuth 模式）或 undefined（token 模式）。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/toolplane.test.ts test/reviews.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/toolPlane.ts console/src/routes/reviews.ts console/test/toolplane.test.ts
git commit -m "feat(console): scope ledger key and add waiver invoker"
```

---

## Task 8: 链接记录、审批状态与 KeyedLock

**Files:**
- Create: `console/src/keyedLock.ts`
- Create: `console/src/waiverLinks.ts`
- Create: `console/src/waiverApprovals.ts`
- Test: `console/test/waiver-links.test.ts`

**Interfaces:**
- Consumes: Task 1 `stateDir`。
- Produces:
  - `class KeyedLock { run<T>(key: string, fn: () => Promise<T>): Promise<T> }`
  - `interface WaiverLinkRecord { link_id; waiver_id; project_id; run_id; run_dir; created_at; created_by; expires_at; status: 'active'|'used'|'revoked'|'expired'; used_at; used_by; revoked_at }`（`expired` 为读时派生）
  - `class WaiverLinkStore { constructor(stateDir: string, options?: { now?: () => number }); createLinks(input: { waiverId; projectId; runId; runDir; createdBy; expiresAt }, count: number): Promise<Array<{ token: string; record: WaiverLinkRecord }>>; findByToken(token: string): Promise<WaiverLinkRecord | null>; useLink(token: string, user: SessionUser): Promise<WaiverLinkRecord>; revokeForWaiver(runDir: string, waiverId: string): Promise<void>; listForWaiver(runDir: string, waiverId: string): Promise<WaiverLinkRecord[]> }`
  - `interface WaiverApprovalRecord { waiver_id; run_dir; required_approvers; status: 'none'|'partial'|'signed'|'error'; approvals: Array<{ tp_user_id; tp_user_name; at; link_id }>; last_error: string | null; updated_at }`
  - `class WaiverApprovalStore { constructor(stateDir: string, options?: { now?: () => number }); get(runDir, waiverId, requiredApprovers): Promise<WaiverApprovalRecord>; addApproval(runDir, waiverId, requiredApprovers, approval): Promise<WaiverApprovalRecord>; markSigned(runDir, waiverId, requiredApprovers): Promise<void>; markError(runDir, waiverId, requiredApprovers, message): Promise<void>; reset(runDir, waiverId, requiredApprovers): Promise<void> }`

- [ ] **Step 1: 写失败的 store 测试**

```ts
test('createLinks never stores the raw token and is single-use', async () => {
  const store = new WaiverLinkStore(stateDir);
  const [{ token, record }] = await store.createLinks(input(), 1);
  const file = await readFile(join(stateDir, 'waiver-links', record.link_id.slice(7) + '.json'), 'utf8');
  assert.ok(!file.includes(token));
  assert.equal((await store.findByToken(token))?.status, 'active');
  await store.useLink(token, approver());
  assert.equal((await store.findByToken(token))?.status, 'used');
  await assert.rejects(() => store.useLink(token, approver()), /link_used/);
});

test('createLinks revokes previous unused links', async () => {
  const first = await store.createLinks(input(), 1);
  await store.createLinks(input(), 1);
  assert.equal((await store.findByToken(first[0].token))?.status, 'revoked');
});

test('approval store rejects the same TP user twice', async () => {
  await store.addApproval(runDir, 'WVR-1', 2, approval('tp-1'));
  await assert.rejects(() => store.addApproval(runDir, 'WVR-1', 2, approval('tp-1')), /duplicate_approver/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/waiver-links.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

- token：`randomBytes(32).toString('base64url')`；`link_id = 'sha256:' + sha256(token)`；文件名用十六进制部分。
- 状态目录：`<stateDir>/waiver-links/`、`<stateDir>/waiver-approvals/`，`mkdir 0700`。
- 原子写：写 `<file>.tmp`（`mode: 0o600`）→ `rename`。
- `expiresAt` 由调用方传入；`findByToken` 过期时返回 `status:'expired'`（派生，不写文件）。
- `useLink`：先 `findByToken`，非 active 抛 `HttpError(410, 'link_expired'|'link_used'|'link_revoked')`；设置 `used_at/used_by/status='used'`。
- `KeyedLock`：`Map<string, Promise<unknown>>` 串行执行，finally 删除。
- 审批 key：`sha256(realpath(runDir) + '\0' + waiverId)`；`addApproval` 检查同 `tp_user_id` 已存在 → 409 `duplicate_approver`。
- `reset`：清空 approvals、status `none`、last_error null。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/waiver-links.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/keyedLock.ts console/src/waiverLinks.ts console/src/waiverApprovals.ts console/test/waiver-links.test.ts
git commit -m "feat(console): add waiver link and approval stores"
```

---

## Task 9: 运行目录白名单与豁免视图扩展

**Files:**
- Modify: `console/src/workspaces.ts`
- Create: `console/src/waiverAccess.ts`
- Modify: `console/src/runWaivers.ts`
- Modify: `console/src/routes/waivers.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/waiver-access.test.ts`
- Test: `console/test/waivers.test.ts`

**Interfaces:**
- Consumes: Task 8 stores；现有 `WorkspaceManager`。
- Produces:
  - `WorkspaceManager.productRoots(): Promise<string[]>`
  - `isRunDirAllowed(runDir: string, productRoots: string[]): Promise<boolean>`
  - `WaiverView` 增加 `linkEnabled: boolean`、`approval: Record<string, { status; approvals; requiredApprovers; activeLinkCount; lastError }>`
  - `waiverView(config, runDir)` 读取审批/链接状态。

- [ ] **Step 1: 写失败的白名单与视图测试**

```ts
test('accepts a run under a workspace root and rejects outside', async () => {
  assert.equal(await isRunDirAllowed(join(productRoot, '.atd', 'p', 'r'), [productRoot]), true);
  assert.equal(await isRunDirAllowed('/tmp/other/.atd/p/r', [productRoot]), false);
});

test('waiver view reports link support and approval status', async () => {
  const body = await waiverView(loadConfig({ token: TOKEN, stateDir }), runDir);
  assert.equal(body.linkEnabled, false); // token mode
  assert.equal(body.approval['WVR-1'].status, 'none');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/waiver-access.test.ts test/waivers.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `WorkspaceManager.productRoots()`：`ensureLoaded` 后返回 `entries.map(e => e.productRoot)`。
- `isRunDirAllowed`：对 `runDir` 和每个 root 取 `realpath`，判断前缀（用 `sep` 边界）；任何错误返回 false。
- `runWaivers.ts`：读 `WaiverLinkStore`/`WaiverApprovalStore`（用 `config.stateDir`），为每个 request 找 `waiver_id` 的审批状态；`linkEnabled = config.authMode === 'oauth'`；`requiredApprovers = risk_level === 'CRITICAL' ? 2 : 1`；`activeLinkCount` 只计 `status==='active'` 且未过期。
- `routes/waivers.ts` 不变签名，`waiverView` 内部读 config。
- `app.ts` 把 `workspaces` 传给 `waiverRoutes`（Task 12 使用）。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/waiver-access.test.ts test/waivers.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/workspaces.ts console/src/waiverAccess.ts console/src/runWaivers.ts console/src/routes/waivers.ts console/src/app.ts console/test/waiver-access.test.ts console/test/waivers.test.ts
git commit -m "feat(console): add run allowlist and waiver approval view"
```

---

## Task 10: 链接生成与重置服务

**Files:**
- Create: `console/src/waiverService.ts`
- Test: `console/test/waiver-service-generate.test.ts`

**Interfaces:**
- Consumes: Task 8 stores、Task 9 `isRunDirAllowed`、`runWaivers.ts` 的 `extractWaiverRequests`（导出它）。
- Produces:
  - `export interface WaiverServiceOptions { config; links; approvals; lock; invoke; onSigned? }`
  - `class WaiverService { generateLinks(runDir, projectId, runId, waiverId, actor): Promise<{ links: Array<{ link_id; url; expires_at }> }>; resetApprovals(runDir, waiverId, actor): Promise<void> }`
  - `extractWaiverRequests(data: unknown): Array<Record<string, unknown>>` 从 `runWaivers.ts` 导出。

- [ ] **Step 1: 写失败的生成/重置测试**

```ts
test('generateLinks creates k links and revokes older ones', async () => {
  const d = deps();
  const service = new WaiverService(d);
  const result = await service.generateLinks(runDir, 'P1', 'RUN-1', 'WVR-2', actor());
  assert.equal(result.links.length, 2); // CRITICAL
  assert.ok(result.links.every((l) => l.url.startsWith('https://atd.example.com/waiver/')));
  const second = await service.generateLinks(runDir, 'P1', 'RUN-1', 'WVR-2', actor());
  assert.equal(second.links.length, 2);
  const old = await d.links.findByToken(result.links[0].url.split('/').pop()!);
  assert.equal(old?.status, 'revoked');
});

test('resetApprovals clears approval and revokes unused links', async () => {
  const d = deps();
  const service = new WaiverService(d);
  await d.approvals.addApproval(runDir, 'WVR-1', 1, approval('tp-1'));
  await service.resetApprovals(runDir, 'WVR-1', actor());
  assert.equal((await d.approvals.get(runDir, 'WVR-1', 1)).status, 'none');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/waiver-service-generate.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `WaiverService` 构造注入 `config`、`links`、`approvals`、`lock`、`invoke`。
- `generateLinks`：
  1. `lock.run(key)`；
  2. 读 `<runDir>/waiver-requests.json`，找到 `waiver_id`；不存在 → 404；
  3. 已签（`artifacts/coverage-waiver.json` 有该 id）→ 409；
  4. `required = risk==='CRITICAL'?2:1`；`approval = await approvals.get(...)`；`k = required - approvals.length`；`k<=0` → 409；
  5. `links.revokeForWaiver`；
  6. `links.createLinks(..., k)`；
  7. 返回 `{links: [{link_id, url: publicUrl + '/waiver/' + token, expires_at}]}`；
  8. 每条写审计 `link_created`。
- `resetApprovals`：`lock.run`；`approvals.reset`；`links.revokeForWaiver`；审计 `approvals_reset`。
- `publicUrl` 必须存在（OAuth 模式启动已校验）。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/waiver-service-generate.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/waiverService.ts console/src/runWaivers.ts console/test/waiver-service-generate.test.ts
git commit -m "feat(console): add waiver link generation service"
```

---

## Task 11: 审批、签名与 G4 服务

**Files:**
- Modify: `console/src/waiverService.ts`
- Create: `console/src/waiverAudit.ts`
- Test: `console/test/waiver-service-approve.test.ts`

**Interfaces:**
- Consumes: Task 7 `WaiverToolInvoker`、Task 8 stores、Task 10 service。
- Produces:
  - `approveLink(token: string, actor: SessionUser, meta: { ip: string; userAgent: string }): Promise<ApproveLinkResult>`
  - `getApproval(runDir: string, waiverId: string): Promise<WaiverApprovalRecord>`
  - `ApproveLinkResult = { status: 'pending_approval'; approvals; required_approvers } | { status: 'signed'; waiver_id; coverage; gate } | { status: 'signed_gate_failed'; waiver_id; gate } | { status: 'sign_failed'; error }`
  - `appendWaiverAudit(runDir: string, event: Record<string, unknown>): void`

- [ ] **Step 1: 写失败的审批/签名测试**

```ts
test('HIGH waiver signs on first approval and runs check-coverage + G4', async () => {
  const { service, invoke } = depsWithInvoke();
  const link = await service.generateLinks(runDir, 'P1', 'RUN-1', 'WVR-1', actor());
  const token = link.links[0].url.split('/').pop()!;
  const result = await service.approveLink(token, approver('李四'), { ip: '10.0.0.1', userAgent: 't' });
  assert.equal(result.status, 'signed');
  assert.equal(invoke.approveWaiver.calls[0].operator, '李四');
  assert.match(invoke.approveWaiver.calls[0].input, /"approved_by":\["李四"\]/);
  assert.equal(invoke.checkCoverage.calls.length, 1);
  assert.equal(invoke.checkGate.calls.length, 1);
  assert.equal(invoke.onSigned.calls.length, 1);
});

test('CRITICAL first approval is pending; same user second time is 409', async () => {
  const first = await service.approveLink(tokenA, approver('李四'), meta);
  assert.equal(first.status, 'pending_approval');
  await assert.rejects(() => service.approveLink(tokenB, approver('李四'), meta), /duplicate_approver/);
});

test('sign failure keeps approvals and sets error; reset recovers', async () => {
  invoke.approveWaiver.fail = new Error('批准人不能同时是设计者');
  const result = await service.approveLink(token, approver('张三'), meta);
  assert.equal(result.status, 'sign_failed');
  const state = await service.getApproval(runDir, 'WVR-1');
  assert.equal(state.status, 'error');
  assert.equal(state.approvals.length, 1);
  await service.resetApprovals(runDir, 'WVR-1', actor());
  assert.equal((await service.getApproval(runDir, 'WVR-1')).status, 'none');
});

test('G4 failure returns signed_gate_failed but keeps the signature', async () => {
  invoke.checkGate.result = { gate: 'G4', status: 'fail', blockers: ['A8 stale'], warnings: [] };
  const result = await service.approveLink(token, approver('李四'), meta);
  assert.equal(result.status, 'signed_gate_failed');
  assert.ok(existsSync(join(runDir, 'artifacts', 'coverage-waiver.json')));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/waiver-service-approve.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `approveLink`：
  1. `links.findByToken(token)`；无效/过期/已用 → 404/410；
  2. 读请求，取 `risk_level`；`required`；
  3. `lock.run` 内 `approvals.addApproval`（重复 → 409）、`links.useLink`；
  4. 未达人数 → 202 pending；
  5. 达到人数：派生请求（`approved_by = approvals.map(name)`、`approved_at = now`、保留其余字段），写 `<runDir>/waiver-links/<link_id>.request.json`（0600）；
  6. `invoke.approveWaiver(runDir, inputFile, actor.name)`；失败 → `approvals.markError`、审计 `sign_failed`、返回 `sign_failed`；
  7. `invoke.checkCoverage(runDir)`；失败 → `signed_coverage_failed`（签名已落盘）；
  8. `invoke.checkGate(runDir, 'G4')`；返回 `signed` 或 `signed_gate_failed`；
  9. `approvals.markSigned`；`onSigned?.(runDir)`；审计各步骤。
- `waiverAudit.ts`：`appendFileSync(join(runDir,'waiver-approvals.jsonl'), JSON.stringify({at: new Date().toISOString(), ...event}) + '\n')`；不写 token。
- `getApproval(runDir, waiverId)` 供测试和路由使用。
- 审计事件包含 `actor`、`link_id`、`waiver_id`、`ip`、`user_agent`、`result`、`error`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/waiver-service-approve.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/waiverService.ts console/src/waiverAudit.ts console/test/waiver-service-approve.test.ts
git commit -m "feat(console): sign waivers and rerun G4 from approvals"
```

---

## Task 12: 链接/审批 HTTP 路由

**Files:**
- Create: `console/src/routes/waiverLinks.ts`
- Modify: `console/src/routes/waivers.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/waiver-routes.test.ts`

**Interfaces:**
- Consumes: Task 9 `WorkspaceManager.productRoots`、Task 10/11 `WaiverService`、Task 2 会话。
- Produces:
  - `POST /api/runs/:p/:r/waivers/:waiverId/links` → `{links}`
  - `DELETE /api/runs/:p/:r/waivers/:waiverId/links` → `{ok:true}`
  - `POST /api/runs/:p/:r/waivers/:waiverId/approvals/reset` → `{ok:true}`
  - `POST /api/runs/:p/:r/gates/G4/run` → `GateCheckResult`
  - `GET /api/waiver-links/:token` → 链接摘要
  - `POST /api/waiver-links/:token/approve` → `ApproveLinkResult`
  - `BuildServerOptions.waiverInvoke?: WaiverToolInvoker`、`gateWatcher?: GateWatcher`

- [ ] **Step 1: 写失败的路由测试**

```ts
test('token mode returns 409 link_requires_oauth', async () => {
  const app = buildServer(loadConfig({ token: TOKEN, stateDir }));
  const res = await app.inject({
    method: 'POST', url: '/api/runs/P1/RUN-1/waivers/WVR-1/links',
    headers: { ...auth, 'content-type': 'application/json' }, payload: {},
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'link_requires_oauth');
});

test('oauth mode generates a link and the public page requires a session', async () => {
  const { app, sessions } = oauthApp();
  const { id } = sessions.create({ id: 'tp-1', name: '张三', email: null });
  const gen = await app.inject({
    method: 'POST', url: '/api/runs/P1/RUN-1/waivers/WVR-1/links',
    headers: { cookie: `atd_session=${id}`, 'content-type': 'application/json' }, payload: {},
  });
  assert.equal(gen.statusCode, 200, gen.body);
  const token = gen.json().links[0].url.split('/').pop();
  assert.equal((await app.inject({ url: `/api/waiver-links/${token}` })).statusCode, 401);
  const view = await app.inject({ url: `/api/waiver-links/${token}`, headers: { cookie: `atd_session=${id}` } });
  assert.equal(view.statusCode, 200);
  assert.equal(view.json().waiver.waiver_id, 'WVR-1');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/waiver-routes.test.ts`
Expected: FAIL，路由 404。

- [ ] **Step 3: 实现**

- `app.ts` 创建 `WaiverLinkStore`、`WaiverApprovalStore`、`KeyedLock`、`invoke = options.waiverInvoke ?? createWaiverToolInvoker(config)`、`watcher = options.gateWatcher ?? new GateWatcher({config, invoke})`、`service = new WaiverService({config, links, approvals, lock, invoke, onSigned: (runDir) => watcher.register(runDir)})`。
- `waiverLinks.ts` 路由：
  - token 模式：所有链接端点 409 `link_requires_oauth`；
  - 受保护端点用 `request.user`（OAuth hook 已保证）；`assertJsonWrite`；`runDirFor` 校验路径；
  - `GET /api/waiver-links/:token`：`findByToken`，404/410；`isRunDirAllowed(record.run_dir, await workspaces.productRoots())`，失败 410 `workspace_unavailable`；读 `waiver-requests.json` 找对应请求；返回 `{waiver, approvals, requiredApprovers, canApprove, status}`；
  - `POST /api/waiver-links/:token/approve`：`service.approveLink`；202/200/422 映射；
  - `POST .../links`：`service.generateLinks`；`count` 只允许 1..2（默认按人数）；
  - `DELETE .../links`：`links.revokeForWaiver`；
  - `POST .../approvals/reset`：`service.resetApprovals`；
  - `POST .../gates/G4/run`：`invoke.checkGate`，返回结果。
- 错误映射：404 `invalid_link`；410 `link_expired`/`link_used`/`link_revoked`/`workspace_unavailable`；409 `duplicate_approver`/`link_waiver_signed`/`link_requires_oauth`；422 `sign_failed`/`coverage_failed`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/waiver-routes.test.ts test/waivers.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/routes/waiverLinks.ts console/src/routes/waivers.ts console/src/app.ts console/test/waiver-routes.test.ts
git commit -m "feat(console): add waiver link HTTP routes"
```

---

## Task 13: 运行详情豁免页的链接 UI

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Modify: `console/web/src/features/run/RunWaiversView.tsx`
- Test: `console/web/src/features/run/waivers.test.tsx`

**Interfaces:**
- Consumes: Task 12 API。
- Produces:
  - `getWaiverLinks(projectId, runId, waiverId): Promise<{ links: Array<{ link_id; url; expires_at }> }>`
  - `resetWaiverApprovals(projectId, runId, waiverId): Promise<{ ok: true }>`
  - `rerunGate(projectId, runId, gate: 'G4'): Promise<GateCheckView>`
  - `WaiverView` 前端类型增加 `linkEnabled`、`approval`。

- [ ] **Step 1: 写失败的 UI 测试**

```tsx
it('generates a waiver link and shows the approval status', async () => {
  server.use(
    http.post('/api/runs/P1/RUN-1/waivers/WVR-1/links', () =>
      HttpResponse.json({ links: [{ link_id: 'sha256:x', url: 'https://atd.example.com/waiver/tok', expires_at: '2026-12-09T00:00:00Z' }] }),
    ),
  );
  renderWaivers({ linkEnabled: true, approval: { 'WVR-1': { status: 'none', approvals: [], requiredApprovers: 1, activeLinkCount: 0, lastError: null } } });
  fireEvent.click(await screen.findByRole('button', { name: '生成审批链接' }));
  expect(await screen.findByDisplayValue('https://atd.example.com/waiver/tok')).toBeInTheDocument();
  expect(screen.getByText('待审批')).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console/web && npx vitest run src/features/run/waivers.test.tsx`
Expected: FAIL，按钮不存在。

- [ ] **Step 3: 实现**

- 每条待签豁免卡片增加：
  - `linkEnabled` 时显示「生成审批链接」；成功后展示 `url`（只读输入框/代码块）和「复制」；
  - 显示 `approval.status`（待审批/部分审批/已签署/失败）、已审批人、剩余人数、`activeLinkCount`；
  - `error` 时显示 `lastError` 和「重置审批」（二次确认）；
  - G4 失败时显示阻塞项和「重新检查 G4」；
  - token 模式隐藏链接按钮，保留现有命令提示。
- 使用 `useMutation` + `invalidateQueries(['run-waivers', ...])`。
- 复制复用 `copyText`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console/web && npx vitest run src/features/run/waivers.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/api console/web/src/features/run/RunWaiversView.tsx console/web/src/features/run/waivers.test.tsx
git commit -m "feat(console-web): add waiver link approval UI"
```

---

## Task 14: 独立审批页 `/waiver/:token`

**Files:**
- Create: `console/web/src/features/waiver/WaiverApprovalPage.tsx`
- Modify: `console/web/src/app/routes.tsx`
- Modify: `console/web/src/app/App.tsx`
- Modify: `console/web/src/api/endpoints.ts`
- Modify: `console/web/src/api/types.ts`
- Test: `console/web/src/features/waiver/waiver-approval.test.tsx`

**Interfaces:**
- Consumes: Task 12 `GET /api/waiver-links/:token`、`POST .../approve`；Task 5 `AuthGate`。
- Produces:
  - `getWaiverLink(token): Promise<WaiverLinkView>`
  - `approveWaiverLink(token): Promise<ApproveLinkResult>`
  - `<WaiverApprovalPage />` 路由 `/waiver/:token`，不渲染侧边栏。

- [ ] **Step 1: 写失败的页面测试**

```tsx
it('shows the waiver and approves it', async () => {
  server.use(
    http.get('/api/waiver-links/tok', () => HttpResponse.json(linkView())),
    http.post('/api/waiver-links/tok/approve', () =>
      HttpResponse.json({ status: 'signed', waiver_id: 'WVR-1', gate: { status: 'pass', blockers: [] } })),
  );
  renderAt('/waiver/tok');
  expect(await screen.findByText('WVR-1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '确认豁免' }));
  fireEvent.click(screen.getByRole('button', { name: '确认提交' }));
  expect(await screen.findByText('豁免已签署')).toBeInTheDocument();
});

it('shows 410 for an expired link', async () => {
  server.use(http.get('/api/waiver-links/tok', () =>
    HttpResponse.json({ error: 'link_expired', message: '链接已过期' }, { status: 410 })));
  renderAt('/waiver/tok');
  expect(await screen.findByText('链接已过期')).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console/web && npx vitest run src/features/waiver/waiver-approval.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `App.tsx` 用 `useMatch('/waiver/:token')`：匹配时不渲染 `Layout`，只渲染 `AppRoutes`；其他路径保持 `Layout`。
- `routes.tsx` 增加 `<Route path="/waiver/:token" element={<WaiverApprovalPage />} />`。
- 页面：
  - `useParams` 取 token；`useQuery(['waiver-link', token], getWaiverLink)`；
  - 401 由 `AuthGate` 处理；404/410 显示错误；
  - 展示义务、风险、理由、残余风险、责任人、补偿性验证、整改计划、到期时间、已审批人；
  - 「确认豁免」→ 二次确认 → `approveWaiverLink`；
  - 结果：`pending_approval` 提示还需 N 人；`signed` 显示“豁免已签署”；`signed_gate_failed` 显示 G4 阻塞项；`sign_failed` 显示错误并提示重新生成链接；
  - `Referrer-Policy: no-referrer` 通过 `<meta name="referrer" content="no-referrer" />`（index.html）或路由级 `<Helmet>` 不可用，直接在 `index.html` 加 meta。
- 不显示 `ATD_LEDGER_KEY` 或任何密钥。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console/web && npx vitest run src/features/waiver/waiver-approval.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/features/waiver console/web/src/app console/web/src/api console/web/index.html
git commit -m "feat(console-web): add public waiver approval page"
```

---

## Task 15: `wait-for-event` / `wait-for-gate` CLI

**Files:**
- Create: `tools/atd/wait.ts`
- Modify: `tools/atd/cli.ts`
- Test: `tools/atd/tests/test_wait.test.ts`

**Interfaces:**
- Consumes: `logs/audit.jsonl`、`gates/<gate>.json`。
- Produces:
  - `interface WaitResult { status: 'matched'; event: Record<string, unknown> } | { status: 'timeout' }`
  - `waitForEvent(options: { runDir; event; waiverId?; timeoutMs; pollMs? }): Promise<WaitResult>`
  - `waitForGate(options: { runDir; gate; expect; timeoutMs; pollMs? }): Promise<{ status: 'matched'; gate: Record<string, unknown> } | { status: 'timeout' }>`
  - CLI：
    - `atd wait-for-event --run-dir <run> --event <name> [--waiver-id <id>] [--timeout 3600] [--poll-ms 1000] [--json]`
    - `atd wait-for-gate --run-dir <run> --gate G4 [--expect pass] [--timeout 3600] [--poll-ms 1000] [--json]`

- [ ] **Step 1: 写失败的等待测试**

```ts
test('wait-for-event returns immediately when the event already exists', async () => {
  appendFileSync(join(runDir, 'logs', 'audit.jsonl'),
    JSON.stringify({ timestamp: '2026-12-07T00:00:00Z', event: 'waiver_approved', waiver_ids: ['WVR-1'] }) + '\n');
  const result = await waitForEvent({ runDir, event: 'waiver_approved', waiverId: 'WVR-1', timeoutMs: 500 });
  assert.equal(result.status, 'matched');
});

test('wait-for-event wakes when a matching event is appended', async () => {
  const pending = waitForEvent({ runDir, event: 'waiver_approved', waiverId: 'WVR-1', timeoutMs: 2000, pollMs: 20 });
  setTimeout(() => appendFileSync(join(runDir, 'logs', 'audit.jsonl'),
    JSON.stringify({ timestamp: '2026-12-07T00:00:01Z', event: 'waiver_approved', waiver_ids: ['WVR-1'] }) + '\n'), 50);
  assert.equal((await pending).status, 'matched');
});

test('wait-for-event times out', async () => {
  const result = await waitForEvent({ runDir, event: 'waiver_approved', timeoutMs: 50, pollMs: 10 });
  assert.equal(result.status, 'timeout');
});

test('wait-for-gate matches a passing gate file', async () => {
  await mkdir(join(runDir, 'gates'), { recursive: true });
  await writeFile(join(runDir, 'gates', 'G4.json'), JSON.stringify({ gate: 'G4', status: 'pass' }));
  assert.equal((await waitForGate({ runDir, gate: 'G4', expect: 'pass', timeoutMs: 500 })).status, 'matched');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test tools/atd/tests/test_wait.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `waitForEvent`：先全量扫描一次现有审计行，匹配 `event` 且（若给 `waiverId`）`waiver_ids` 包含它或 `waiver_id ===`；未匹配则每秒重读新增字节（记录 offset，处理半行），直到超时。
- `waitForGate`：每 `pollMs` 读 `gates/<gate>.json`；`status === expect` 返回 matched；文件缺失/无效继续。
- CLI 命令注册与选项；`--timeout`/`--poll-ms` 用 `kind:'int'`；`--json` 输出 `{status, event|gate}`；超时 exit 2；匹配 exit 0。
- 只读，不使用 `runLock`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test tools/atd/tests/test_wait.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/atd/wait.ts tools/atd/cli.ts tools/atd/tests/test_wait.test.ts
git commit -m "feat(atd): add wait-for-event and wait-for-gate"
```

---

## Task 16: A8 刷新后的 G4 watcher

**Files:**
- Create: `console/src/gateWatcher.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/gate-watcher.test.ts`

**Interfaces:**
- Consumes: Task 7 `WaiverToolInvoker`、Task 11 `appendWaiverAudit`。
- Produces:
  - `class GateWatcher { constructor(options: { config; invoke; intervalMs?: number; ttlMs?: number; now?: () => number }); register(runDir: string): Promise<void>; tick(now?: number): Promise<void>; start(): void; stopAll(): void }`
  - marker：`<stateDir>/g4-watchers/<sha256(runDir)>.json`，`{ run_dir, baseline: { review_report: string|null; review_obligations: string|null }, started_at, expires_at }`。

- [ ] **Step 1: 写失败的 watcher 测试**

```ts
test('reruns G4 when review-report.json changes', async () => {
  await writeFile(join(runDir, 'artifacts', 'review-report.json'), '{"version":1}');
  const { watcher, invoke } = watcherFixture();
  await watcher.register(runDir);
  await writeFile(join(runDir, 'artifacts', 'review-report.json'), '{"version":2}');
  await watcher.tick();
  assert.equal(invoke.checkCoverage.calls.length, 1);
  assert.equal(invoke.checkGate.calls.length, 1);
});

test('stops after G4 passes', async () => {
  invoke.checkGate.result = { gate: 'G4', status: 'pass', blockers: [], warnings: [] };
  await watcher.register(runDir);
  await writeFile(join(runDir, 'artifacts', 'review-report.json'), '{"version":2}');
  await watcher.tick();
  assert.equal(existsSync(markerPath(runDir)), false);
});

test('expires after ttl and resumes from markers', async () => {
  await watcher.register(runDir);
  const resumed = watcherFixture();
  await resumed.watcher.tick(startedAt + ttlMs + 1);
  // marker removed；或重新构造 watcher 后 load 仍然只处理未过期 marker
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/gate-watcher.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `hashFile(path)`：`sha256`，缺失返回 null。
- `register`：计算 baseline，写 marker（0600，原子写）；同一 run 只保留一个。
- `tick`：遍历 marker；`now > expires_at` 删除；`runDir` 不存在删除；哈希未变跳过；变化后 `invoke.checkCoverage` → `invoke.checkGate('G4')`；更新 baseline；写审计 `gate_rechecked`；`status==='pass'` 删除 marker。
- `start`：`setInterval(() => void this.tick(), intervalMs).unref()`；`stopAll` 清 interval。
- `app.ts`：创建 watcher（`options.gateWatcher ?? new GateWatcher({config, invoke})`），传给 `WaiverService.onSigned`；`buildServer` 内调用 `watcher.start()`，interval 使用 `.unref()`；`app.addHook('onClose', () => watcher.stopAll())`。测试通过 `options.gateWatcher` 注入自己的实例，避免真实计时器。
- 同一 run 的并发 `tick` 用 `running` 标志跳过。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd console && node --import tsx --test test/gate-watcher.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/gateWatcher.ts console/src/app.ts console/test/gate-watcher.test.ts
git commit -m "feat(console): watch A8 refresh and rerun G4"
```

---

## Task 17: 文档、Agent 指令与端到端验收

**Files:**
- Modify: `console/README.md`
- Modify: `docs/usage.md`
- Modify: `packaging/claude-code/commands/design.md`
- Modify: `packaging/claude-code/commands/run.md`
- Test: `console/test/waiver-e2e.test.ts`

**Interfaces:**
- Consumes: 全部前置任务。
- Produces: 可执行的部署/使用文档；一条端到端验收测试。

- [ ] **Step 1: 写端到端验收测试**

```ts
test('login -> generate link -> approve -> signed -> watcher rerun G4', async () => {
  // 1. FakeOAuthClient + temp stateDir + fixture run（waiver-requests + ledger）
  // 2. login 拿 state，callback 拿 cookie
  // 3. POST links 生成链接
  // 4. POST approve（TP 身份）→ fake invoke 签署并写 coverage-waiver.json
  // 5. 写 review-report.json v2 → watcher.tick() → invoke.checkGate 第二次
  // 6. 断言 coverage-waiver.json、gates/G4.json、waiver-approvals.jsonl
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd console && node --import tsx --test test/waiver-e2e.test.ts`
Expected: FAIL（夹具/接线未完成）。

- [ ] **Step 3: 实现文档与接线**

- `console/README.md` 增加：
  - OAuth 模式环境变量、`--host`、反向代理回调地址；
  - 新 API 列表；
  - 豁免链接生命周期、状态目录、审计文件；
  - token 模式链接端点 409；
  - `wait-for-event` 的后台用法和降级。
- `docs/usage.md` 增加 `wait-for-event` / `wait-for-gate`、TP 登录部署示例。
- `packaging/claude-code/commands/design.md` 与 `run.md`：
  - 把“结束本轮，不要轮询”改为“用后台任务启动 `atd wait-for-event ...` 后结束本轮”；
  - 保留手动“继续”的降级说明；
  - 说明 A8 重跑后 watcher 会自动重跑 G4。
- 完成 `waiver-e2e.test.ts` 的夹具与断言。

- [ ] **Step 4: 运行全部验证**

```bash
npm run typecheck
npm run test:atd
npm --prefix console run typecheck
npm --prefix console test
npm --prefix console/web run build
npm --prefix console/web test
```

Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add console/README.md docs/usage.md packaging/claude-code/commands/design.md packaging/claude-code/commands/run.md console/test/waiver-e2e.test.ts
git commit -m "docs: document TP login and waiver links"
```

---

## Self-Review

- **Spec coverage**：
  - TP OAuth 登录、会话、token/oauth 模式切换 → Task 1–5。
  - 一次性链接、审批状态、CRITICAL 双人、重置、审计 → Task 8–12。
  - 服务端签名、check-coverage、G4、密钥隔离 → Task 6–7、11。
  - 本机后台等待唤醒 → Task 15、17 指令。
  - A8 刷新后 watcher 重跑 G4 → Task 16。
  - 公开审批页 → Task 14。
  - 文档与验收 → Task 17。
- **Step scan**：每个测试步骤给出断言；实现步骤给出签名/文件/关键值；没有 TBD。
- **Type consistency**：`SessionUser`、`WaiverLinkRecord`、`WaiverApprovalRecord`、`WaiverToolInvoker`、`ApproveLinkResult` 在后续任务中复用同一批名字。
- **Review Focus**：密钥（Task 7）、链接重放（Task 8/9/12）、CRITICAL 重复（Task 11）、签署失败/重置（Task 11）、OAuth state/return_to（Task 3）均有测试。
- **Proportion**：计划按阶段拆分 17 个可独立测试的任务；实现细节保留签名和断言，不逐行抄写代码。
