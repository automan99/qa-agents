# 灵测平台控制台重构 P0：产品面实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 拆分插件的 `pluginRoot` 与产品仓库的 `productRoot`，增加只读产品仓库扫描层，交付「产品」页与「需求详情」页：按需求浏览正式用例、pytest 脚本、设计文档与提交记录。

**Architecture:** 服务端新增 `console/src/product/*` 只读扫描模块，所有相对路径经 `safeProductPath` / `resolveProductFile` 限制在 `productRoot`；Git 只读通过 `git -C <productRoot>` 子进程。`productRoot = dirname(--root)`，`pluginRoot` 继续承担工具面、内置规则、capabilities 与前端静态资源。前端新增 `features/product`，复用现有 `Card` / `Badge` / `Tabs` / `Spinner` / `ErrorState`，内容区改为全宽。

**Tech Stack:** Node.js 20+、TypeScript、Fastify 5、`node:test`、React 19、React Router 7、TanStack Query 5、Vite 7、Vitest 3、MSW 2、Tailwind 4。

**Spec:** `docs/superpowers/specs/2026-12-05-console-product-workspace-design.md`
**Prototype:** `docs/superpowers/prototypes/2026-12-05-console-redesign.html`，关键截图在 `docs/superpowers/prototypes/shots/`（`04-products.png`、`04b-product-case.png`、`05-requirement-cases.png`、`07-requirement-design.png`）。

**Scope:** 本计划只覆盖 spec 的 **P0**。P1（工作台 / 运行列表信号）、P2（运行详情关联 / 全局搜索）、P3（入库，spec 已暂缓）是后续独立计划。本计划不实现 promotion，不新增写路径。

## Global Constraints

- `--root` 约定始终是 `<productRoot>/.atd`；`productRoot = dirname(resolve(root))`。`pluginRoot` 是插件资产根（`tools/atd`、`webRoot`、内置 `rules/`、`capabilities`、`agents` / `skills`）。
- 四个产品目录默认 `cases/`、`specs/`、`keywords/`、`resources/`；目录名可配置，但不得包含路径分隔符。
- 产品面只读：不编辑正式产物、不执行 pytest、不调用模型、不写 `.atd` 或产品目录。
- 控制台不重算门禁、覆盖义务或质量分；P0 不读取这些判定。
- 所有 `/api/*` 请求必须带 `x-atd-token`（`/api/health` 除外；`/api/events` 可用 query token）。本计划新增接口全部是 GET。
- 所有用户提供的相对路径必须经 `safeProductPath`；拒绝绝对路径、`..` 和空段。读取文件时再用 `resolveProductFile` 校验 realpath，避免符号链接逃逸。
- 本地优先：只监听 `127.0.0.1`；前端资源本地打包，不依赖 CDN。
- 布局全宽：内容区不再使用 `max-w-[1120px]`。
- 人类可读文案用中文；机器标识、路径、字段名保持英文。
- 本计划不新增前端运行时依赖；Markdown 用最小块级渲染（标题 / 列表 / 围栏代码 / 段落），pytest 高亮用最小 Python tokenizer，不引入第三方渲染器。
- 测试命令（先完成 Task 0 安装）：
  - `npm --prefix console test`
  - `npm --prefix console/web test`
  - `npm --prefix console run typecheck`
  - `npm --prefix console/web run build`
  - `npm run typecheck`（工具面未改，但最终验证要过）

## Review Focus

以下输入/条件最容易在实现时被忽略；每个 owning task 必须有对应测试：

1. **路径穿越 / 绝对路径**：`requirement`、`file`、`path` 查询参数出现 `../`、`%2e%2e%2f`、`/etc/passwd`、Windows 盘符时 → `400 invalid_path`，绝不读到 `productRoot` 之外（包括符号链接）。
2. **中文 / 空格 / 斜杠需求路径**：`交易/订单退款`、带空格目录、URL 编码后的 `%2F` → 服务端解析、前端深链和复制路径都正确。
3. **缺失目录 / 非 git 仓库 / 空产品根**：产品页显示空态和路径提示，overview 不 500；git 不可用时 `branch` / `lastCommit` 为 `null` 并给出 `warnings`。
4. **损坏或 legacy Case YAML**：解析失败不崩溃；返回原文 + legacy / 迁移提示，列表页可继续浏览其他文件。
5. **二进制或超大设计 / 脚本文件**：`text: null` / `truncated: true`，页面显示「无法预览 / 已截断」，不把整文件塞进响应或 DOM。

---

## Task 0: 安装依赖并记录基线

**Files:** 无

- [ ] **Step 0.1: 安装三个包的依赖**

Run:
```bash
npm ci
npm --prefix console ci
npm --prefix console/web ci
```

Expected: 三个命令成功，生成根 `node_modules/`、`console/node_modules/`、`console/web/node_modules/`。

- [ ] **Step 0.2: 记录当前测试基线**

Run:
```bash
npm --prefix console test
npm --prefix console/web test
npm run typecheck
npm --prefix console run typecheck
```

Expected: 记录已有失败项。若已有失败，先不要修；在实施说明里注明，后续任务只对自己引入的失败负责。

---

## Task 1: 拆分 `pluginRoot` 与 `productRoot`

**Files:**
- Modify: `console/src/config.ts`
- Modify: `console/src/args.ts`
- Modify: `console/src/main.ts`
- Modify: `console/src/capabilities.ts`
- Modify: `console/src/agentsView.ts`
- Modify: `console/src/rulesStore.ts`
- Modify: `console/src/toolPlane.ts`
- Modify: `console/src/routes/settings.ts`
- Test: `console/test/config.test.ts`
- Test: `console/test/args.test.ts`
- Test: `console/test/settings.test.ts`

**Interfaces:**
- Consumes: `paths.ts` 的 `safeJoin`。
- Produces:
  - `export interface ProductDirs { cases: string; specs: string; keywords: string; resources: string }`
  - `export const DEFAULT_PRODUCT_DIRS: ProductDirs`
  - `export function parseProductDirs(raw: string): ProductDirs`
  - `export interface ConsoleConfig` 增加 `pluginRoot: string`、`productRoot: string`、`productDirs: ProductDirs`；删除 `repoRoot`。
  - `loadConfig(overrides: Partial<ConsoleConfig>)` 的派生规则：
    - `pluginRoot = overrides.pluginRoot ?? defaultRepoRoot`
    - 未给 `root` 时 `root = join(overrides.productRoot ?? pluginRoot, '.atd')`
    - `productRoot = overrides.productRoot ?? dirname(resolve(root))`
    - `webRoot = overrides.webRoot ?? join(pluginRoot, 'console', 'web', 'dist')`
    - `rulesRoot = overrides.rulesRoot ?? join(pluginRoot, 'rules')`
    - `rulesOverlay = overrides.rulesOverlay ?? join(productRoot, 'rules')`
    - `productDirs = { ...DEFAULT_PRODUCT_DIRS, ...overrides.productDirs }`
  - `parseArgs` 增加 `productDirs?: ProductDirs`，对应 `--product-dirs cases,specs,keywords,resources`。
  - `/api/settings` 返回 `pluginRoot`、`productRoot`、`productDirs`、`rulesRoot`、`rulesOverlay`。

- [ ] **Step 1: 写失败测试**

更新 `console/test/config.test.ts`：

```ts
import { loadConfig, parseProductDirs } from '../src/config.js';
import { repoRoot, TOKEN } from './helpers.js';

test('loadConfig defaults', () => {
  const c = loadConfig({ token: TOKEN });
  assert.equal(c.pluginRoot, repoRoot);
  assert.equal(c.productRoot, repoRoot);
  assert.equal(c.root, repoRoot + '/.atd');
  assert.deepEqual(c.productDirs, {
    cases: 'cases', specs: 'specs', keywords: 'keywords', resources: 'resources',
  });
});

test('loadConfig derives productRoot from the .atd root', () => {
  const c = loadConfig({ root: '/tmp/product/.atd', token: TOKEN });
  assert.equal(c.pluginRoot, repoRoot);
  assert.equal(c.productRoot, '/tmp/product');
  assert.equal(c.rulesRoot, repoRoot + '/rules');
  assert.equal(c.rulesOverlay, '/tmp/product/rules');
});

test('loadConfig accepts explicit roots and partial product dirs', () => {
  const c = loadConfig({
    pluginRoot: '/opt/plugin',
    productRoot: '/tmp/product',
    productDirs: { cases: 'case', specs: 'spec' },
    token: TOKEN,
  });
  assert.equal(c.pluginRoot, '/opt/plugin');
  assert.equal(c.productRoot, '/tmp/product');
  assert.equal(c.root, '/tmp/product/.atd');
  assert.deepEqual(c.productDirs, {
    cases: 'case', specs: 'spec', keywords: 'keywords', resources: 'resources',
  });
  assert.equal(c.webRoot, '/opt/plugin/console/web/dist');
});

test('parseProductDirs rejects path separators and wrong arity', () => {
  assert.deepEqual(parseProductDirs('case,spec,kw,res'), {
    cases: 'case', specs: 'spec', keywords: 'kw', resources: 'res',
  });
  assert.throws(() => parseProductDirs('a,b,c'), /invalid product dirs/);
  assert.throws(() => parseProductDirs('a,b,c,d/e'), /invalid product dirs/);
});
```

更新 `console/test/args.test.ts`：

```ts
assert.deepEqual(
  parseArgs(['--product-dirs', 'case,spec,kw,res']).productDirs,
  { cases: 'case', specs: 'spec', keywords: 'kw', resources: 'res' },
);
assert.throws(() => parseArgs(['--product-dirs', 'a,b,c']), /invalid product dirs/);
```

更新 `console/test/settings.test.ts`（复用同一个 `config`）：

```ts
const config = loadConfig({ token: TOKEN });
const app = buildServer(config);
const body = (await app.inject({ url: '/api/settings', headers: { 'x-atd-token': TOKEN } })).json();
assert.equal(body.pluginRoot, config.pluginRoot);
assert.equal(body.productRoot, config.productRoot);
assert.deepEqual(body.productDirs, config.productDirs);
assert.equal(body.rulesRoot, config.rulesRoot);
assert.equal(body.rulesOverlay, config.rulesOverlay);
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
node --import tsx --test console/test/config.test.ts
node --import tsx --test console/test/args.test.ts
node --import tsx --test console/test/settings.test.ts
```

Expected: FAIL，`pluginRoot` / `productRoot` / `parseProductDirs` 不存在或类型不匹配。

- [ ] **Step 3: 实现配置拆分并更新所有 `repoRoot` 调用**

`console/src/config.ts`：

```ts
export interface ProductDirs {
  cases: string;
  specs: string;
  keywords: string;
  resources: string;
}

export const DEFAULT_PRODUCT_DIRS: ProductDirs = {
  cases: 'cases',
  specs: 'specs',
  keywords: 'keywords',
  resources: 'resources',
};

export function parseProductDirs(raw: string): ProductDirs {
  const parts = raw.split(',').map((part) => part.trim());
  if (
    parts.length !== 4 ||
    parts.some(
      (part) =>
        part === '' || part === '.' || part === '..' || /[\\/]/.test(part),
    )
  ) {
    throw new Error('invalid product dirs');
  }
  return {
    cases: parts[0],
    specs: parts[1],
    keywords: parts[2],
    resources: parts[3],
  };
}
```

`ConsoleConfig` 用 `pluginRoot` / `productRoot` / `productDirs` 替换 `repoRoot`。`loadConfig` 按 Interfaces 的派生规则实现；签名改为：

```ts
export function loadConfig(
  overrides: Partial<Omit<ConsoleConfig, 'productDirs'>> & {
    productDirs?: Partial<ProductDirs>;
  } = {},
): ConsoleConfig
```

这样测试可以只覆盖 `cases` / `specs` 两个目录。

`console/src/args.ts` 导入 `parseProductDirs` 与 `ProductDirs`，增加 `--product-dirs` 分支。

`console/src/main.ts` 把 `productDirs: args.productDirs` 传给 `loadConfig`。

把所有 `config.repoRoot` 改为 `config.pluginRoot`：`capabilities.ts`、`agentsView.ts`、`rulesStore.ts`、`toolPlane.ts`。`rulesStore.ts` 的 `displayPath` 也改为相对 `pluginRoot`。

`console/src/routes/settings.ts` 返回值增加：

```ts
pluginRoot: config.pluginRoot,
productRoot: config.productRoot,
productDirs: config.productDirs,
rulesRoot: config.rulesRoot,
rulesOverlay: config.rulesOverlay,
```

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
node --import tsx --test console/test/config.test.ts
node --import tsx --test console/test/args.test.ts
node --import tsx --test console/test/settings.test.ts
npm --prefix console run typecheck
```

Expected: PASS，且 typecheck 无 `repoRoot` 残留。

- [ ] **Step 5: 提交**

```bash
git add console/src console/test
git commit -m "feat(console): split pluginRoot and productRoot"
```

---

## Task 2: 产品面路径与文件遍历

**Files:**
- Create: `console/src/product/paths.ts`
- Create: `console/src/product/walk.ts`
- Test: `console/test/product-paths.test.ts`

**Interfaces:**
- Consumes: `console/src/paths.ts` 的 `safeJoin`、`console/src/errors.ts` 的 `HttpError`。
- Produces:
  - `export function normalizeProductRelative(value: string): string`
  - `export function safeProductPath(productRoot: string, relative: string): string`
  - `export async function resolveProductFile(productRoot: string, relative: string): Promise<string>`
  - `export interface WalkedFile { path: string; size: number; modifiedAt: string }`
  - `export interface WalkOptions { extensions?: string[]; includeHidden?: boolean }`
  - `export async function walkFiles(productRoot: string, relativeDir: string, options?: WalkOptions): Promise<WalkedFile[]>`
  - `export async function productPathExists(productRoot: string, relative: string): Promise<boolean>`

- [ ] **Step 1: 写失败测试**

`console/test/product-paths.test.ts`：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeProductRelative,
  resolveProductFile,
  safeProductPath,
} from '../src/product/paths.js';
import { walkFiles } from '../src/product/walk.js';

test('normalizes separators and rejects escapes', () => {
  assert.equal(
    normalizeProductRelative('cases\\交易/订单退款//a.yaml'),
    'cases/交易/订单退款/a.yaml',
  );
  assert.throws(() => normalizeProductRelative('../etc/passwd'), /invalid_path/);
  assert.throws(() => normalizeProductRelative('/etc/passwd'), /invalid_path/);
  assert.throws(() => normalizeProductRelative('cases/../../etc/passwd'), /invalid_path/);
  assert.throws(() => normalizeProductRelative('C:\\Windows\\win.ini'), /invalid_path/);
});

test('resolveProductFile rejects symlinks that leave the product root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-paths-'));
  await mkdir(join(root, 'cases'), { recursive: true });
  const outside = await mkdtemp(join(tmpdir(), 'atd-product-outside-'));
  await writeFile(join(outside, 'secret.txt'), 'secret');
  await symlink(join(outside, 'secret.txt'), join(root, 'cases', 'link.txt'));
  await assert.rejects(
    () => resolveProductFile(root, 'cases/link.txt'),
    /invalid_path/,
  );
});

test('walkFiles returns product-relative POSIX paths and skips hidden dirs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-walk-'));
  await mkdir(join(root, 'cases', 'a', 'deep'), { recursive: true });
  await mkdir(join(root, 'cases', '.hidden'), { recursive: true });
  await writeFile(join(root, 'cases', 'a', 'one.yaml'), '- case_code: TC-1\n');
  await writeFile(join(root, 'cases', 'a', 'deep', 'two.yaml'), '- case_code: TC-2\n');
  await writeFile(join(root, 'cases', '.hidden', 'x.yaml'), '- case_code: TC-3\n');
  await writeFile(join(root, 'cases', 'a', 'notes.txt'), 'ignored');

  const files = await walkFiles(root, 'cases', { extensions: ['.yaml'] });
  assert.deepEqual(files.map((file) => file.path), [
    'cases/a/deep/two.yaml',
    'cases/a/one.yaml',
  ]);
  assert.deepEqual(await walkFiles(root, 'missing'), []);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test console/test/product-paths.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `paths.ts` 与 `walk.ts`**

`paths.ts`：

```ts
import { realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { HttpError } from '../errors.js';
import { safeJoin } from '../paths.js';

export function normalizeProductRelative(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  if (
    normalized.startsWith('/') ||
    /^[A-Za-z]:\//.test(normalized)
  ) {
    throw new HttpError(400, 'invalid_path', 'absolute paths are not allowed');
  }
  const segments = normalized
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments.some((segment) => segment === '..')) {
    throw new HttpError(400, 'invalid_path', 'invalid relative path');
  }
  return segments.join('/');
}

export function safeProductPath(productRoot: string, relative: string): string {
  return safeJoin(productRoot, ...normalizeProductRelative(relative).split('/'));
}

export async function resolveProductFile(
  productRoot: string,
  relative: string,
): Promise<string> {
  const target = safeProductPath(productRoot, relative);
  let realRoot: string;
  let realTarget: string;
  try {
    [realRoot, realTarget] = await Promise.all([
      realpath(productRoot),
      realpath(target),
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new HttpError(404, 'not_found', `file not found: ${relative}`);
    }
    throw error;
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    throw new HttpError(400, 'invalid_path', 'path escapes product root');
  }
  return target;
}
```

`productRoot` 本身不存在时也返回 `404 product_root_not_found`；调用方据此显示空态，不要 500。

`walk.ts`：

- `walkFiles` 用 `safeProductPath` 打开目录；目录不存在或不是目录 → `[]`。
- 递归 `readdir(..., { withFileTypes: true })`；跳过 `entry.isSymbolicLink()`、隐藏目录/文件（除非 `includeHidden`）。
- `options.extensions` 存在时只收对应后缀（大小写不敏感）。
- 路径用 `relative(productRoot, absolute)`，把 `\\` 换成 `/`，排序返回。
- `modifiedAt` 用 `stat.mtime.toISOString()`，`size` 用 `stat.size`。
- `productPathExists` 用 `stat`，吞掉 `ENOENT`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test console/test/product-paths.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/product console/test/product-paths.test.ts
git commit -m "feat(console): add safe product path and file walk helpers"
```

---

## Task 3: Case YAML v2 解析与用例读取

**Files:**
- Create: `console/src/product/types.ts`
- Create: `console/src/product/cases.ts`
- Test: `console/test/product-cases.test.ts`

**Interfaces:**
- Consumes: `yaml` 的 `parseAllDocuments`、`walk.ts`、`paths.ts`、`ConsoleConfig.productDirs`。
- Produces:
  - `export interface CommitSummary { sha: string; shortSha: string; at: string; subject: string }`
  - `export interface ProductCaseSummary { id: string; caseCode: string | null; title: string; modulePath: string; caseType: string; priority: string; testMethod: string; status: string | null; tags: string[]; file: string; legacy: boolean }`
  - `export interface ProductCaseStep { action: string; expected: string }`
  - `export interface ProductScriptLink { path: string; inferred: boolean }`
  - `export interface ProductCaseDetail extends ProductCaseSummary { requirement: string; preconditions: string[]; steps: ProductCaseStep[]; postconditions: string[]; testData: unknown[]; requirementIds: string[]; testPointIds: string[]; designMethod: string | null; demandId: string | null; extensionFields: Record<string, unknown>; raw: string; script: ProductScriptLink | null }`
  - `export interface ParsedCaseFile { cases: ProductCaseDetail[]; errors: string[] }`
  - `export function parseCaseFile(requirement: string, file: string, raw: string): ParsedCaseFile`
  - `export function normalizeCaseKey(value: string): string`
  - `export async function listCaseRequirementIds(config: ConsoleConfig): Promise<string[]>`
  - `export async function listCases(config: ConsoleConfig, requirement?: string): Promise<{ items: ProductCaseSummary[]; warnings: string[] }>`
  - `export async function readCase(config: ConsoleConfig, requirement: string, file: string, id: string): Promise<ProductCaseDetail>`

- [ ] **Step 1: 写失败测试**

`console/test/product-cases.test.ts`：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { listCases, parseCaseFile, readCase } from '../src/product/cases.js';
import { repoRoot, TOKEN } from './helpers.js';

const V2 = `- case_code: TC_ORDER_001
  name: 订单金额最小值校验
  path: 订单/下单/金额校验
  case_type: 功能用例
  priority: Level1
  content:
    preconditions:
      - 用户已登录
    steps:
      - step: 输入金额 199.99
        expected: 提示最小金额为 200
    postconditions:
      - 订单状态为已创建
  test_point_ids: [TP-ORDER-001]
  requirement_ids: [REQ-ORDER-001]
  design_method: boundary-value
  tags: [smoke]
`;

test('parseCaseFile reads Case YAML v2 fields', () => {
  const parsed = parseCaseFile('交易/订单退款', 'cases/交易/订单退款/cases.yaml', V2);
  assert.deepEqual(parsed.errors, []);
  const item = parsed.cases[0];
  assert.equal(item.id, 'TC_ORDER_001');
  assert.equal(item.caseCode, 'TC_ORDER_001');
  assert.equal(item.title, '订单金额最小值校验');
  assert.equal(item.modulePath, '订单/下单/金额校验');
  assert.deepEqual(item.preconditions, ['用户已登录']);
  assert.deepEqual(item.steps, [
    { action: '输入金额 199.99', expected: '提示最小金额为 200' },
  ]);
  assert.equal(item.legacy, false);
  assert.equal(item.file, 'cases/交易/订单退款/cases.yaml');
});

test('parseCaseFile marks legacy and malformed YAML without throwing', () => {
  const legacy = parseCaseFile(
    '交易/订单退款',
    'cases/交易/订单退款/legacy.yaml',
    '- name: 旧用例\n  steps: [下单]\n  expected_results: [成功]\n',
  );
  assert.equal(legacy.cases[0].caseCode, null);
  assert.equal(legacy.cases[0].legacy, true);
  assert.deepEqual(legacy.cases[0].steps, [
    { action: '下单', expected: '成功' },
  ]);

  const broken = parseCaseFile(
    '交易/订单退款',
    'cases/交易/订单退款/broken.yaml',
    '- case_code: [",
  );
  assert.equal(broken.cases.length, 1);
  assert.equal(broken.cases[0].legacy, true);
  assert.ok(broken.errors.length > 0);
  assert.match(broken.errors[0], /broken\.yaml/);
});

test('listCases and readCase resolve Chinese requirement paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-cases-'));
  await mkdir(join(root, 'cases', '交易', '订单退款'), { recursive: true });
  const file = join(root, 'cases', '交易', '订单退款', 'cases.yaml');
  await writeFile(file, V2);
  const config = loadConfig({
    pluginRoot: repoRoot,
    productRoot: root,
    root: join(root, '.atd'),
    token: TOKEN,
  });

  const list = await listCases(config, '交易/订单退款');
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].id, 'TC_ORDER_001');

  const detail = await readCase(
    config,
    '交易/订单退款',
    'cases/交易/订单退款/cases.yaml',
    'TC_ORDER_001',
  );
  assert.equal(detail.requirement, '交易/订单退款');
  assert.equal(detail.raw, V2);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test console/test/product-cases.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 Case YAML v2 解析**

`console/src/product/types.ts` 放本计划共享的结构；各 task 把自己的类型定义加进去，模块从该文件导入并 `export type` 复用。本 task 先放 `CommitSummary` 与 case 相关类型（`ProductCaseSummary`、`ProductCaseStep`、`ProductScriptLink`、`ProductCaseDetail`、`ParsedCaseFile`）。

`cases.ts` 解析规则：

- `parseAllDocuments(raw)`；任一文档 `doc.errors.length > 0`、或 `doc.toJS()` 抛错时，把该文档视为损坏：追加错误 `file: <message>`，并产出一条 legacy 记录（`id = file`、`title = file`、`caseCode = null`、`legacy = true`、`raw = raw`），其余文档继续解析。`parseAllDocuments` 本身抛错时同样退化为一条 legacy 记录。
- 文档值支持三种形状：顶层数组、`{ cases: [...] }`、单个对象。
- 每个条目映射：
  - `caseCode = typeof item.case_code === 'string' && item.case_code ? item.case_code : null`
  - `id = caseCode ?? `${file}#${index}``
  - `title = item.name` 或 `caseCode` 或 `'未命名用例'`
  - `modulePath = item.path` 或 `'未分类'`
  - `caseType = item.case_type` 或 `'未知'`
  - `priority = item.priority` 或 `'—'`
  - `testMethod = item.test_method` 或 `'—'`
  - `status = typeof item.status === 'string' ? item.status : null`
  - `tags = string[]（item.tags）`
  - `preconditions = string[]（item.content?.preconditions）`
  - `steps = item.content?.steps[]`，每项 `{ action: String(step.step ?? step.action ?? ''), expected: String(step.expected ?? '') }`；没有 content.steps 时用顶层 `steps` 与 `expected_results` 按下标配对
  - `postconditions = string[]（item.content?.postconditions）`
  - `testData = Array.isArray(item.test_data) ? item.test_data : []`
  - `requirementIds = string[]（item.requirement_ids）`
  - `testPointIds = string[]（item.test_point_ids）`
  - `designMethod = typeof item.design_method === 'string' ? item.design_method : null`
  - `demandId = typeof item.demand_id === 'string' ? item.demand_id : null`
  - `extensionFields = isDict(item.extension_fields) ? item.extension_fields : {}`
  - `legacy = caseCode === null || !isDict(item.content)`
  - `script = null`（Task 4 / 路由层补）
- `normalizeCaseKey(value)`：`value.toLowerCase().replace(/[^a-z0-9]/g, '')`。

`listCases(config, requirement?)`：

- `listCaseRequirementIds(config)`：递归 `casesDir`，某目录直接包含 `.yaml` / `.yml` 时，该目录相对 `casesDir` 的路径就是一个需求 ID；返回排序后的 ID。
- `requirement` 存在时只扫描 `safeProductPath(productRoot, `${casesDir}/${requirement}`)`；不存在时扫描 `casesDir` 下所有目录（用 `listCaseRequirementIds`）。
- 用 `walkFiles(productRoot, relativeDir, { extensions: ['.yaml', '.yml'] })`。
- 每个文件读 UTF-8，`parseCaseFile`；解析错误写入 `warnings`（`file: message`），legacy 记录仍返回。
- 列表返回 `ProductCaseSummary`（去掉 detail 字段）。

`readCase(config, requirement, file, id)`：

- `file` 必须是 `${casesDir}/${requirement}/` 前缀且以 `.yaml` / `.yml` 结尾，否则 `400 invalid_path`。
- 用 `resolveProductFile` 读取；文件不存在 → `404 case_file_not_found`。
- `parseCaseFile` 后按 `id` 查找；找不到 → `404 case_not_found`。
- 返回 detail；`script` 先保持 `null`。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test console/test/product-cases.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/product console/test/product-cases.test.ts
git commit -m "feat(console): parse Case YAML v2 from the product repo"
```

---

## Task 4: pytest 脚本与设计 / 关键字 / 资源文件读取

**Files:**
- Create: `console/src/product/scripts.ts`
- Create: `console/src/product/files.ts`
- Create: `console/test/product-fixtures.ts`
- Test: `console/test/product-scripts.test.ts`
- Test: `console/test/product-files.test.ts`

**Interfaces:**
- Consumes: `walk.ts`、`paths.ts`、`cases.ts` 的 `normalizeCaseKey` / `listCases`、`ConsoleConfig.productDirs`。
- Produces:
  - `export interface ProductScriptSummary { path: string; size: number; modifiedAt: string; linkedCaseIds: string[]; inferred: boolean }`
  - `export interface ProductScriptView extends ProductScriptSummary { text: string | null; binary: boolean; truncated: boolean }`
  - `export async function listScripts(config: ConsoleConfig, requirement: string): Promise<ProductScriptSummary[]>`
  - `export async function readScript(config: ConsoleConfig, requirement: string, file: string): Promise<ProductScriptView>`
  - `export async function findScriptForCase(config: ConsoleConfig, requirement: string, caseCode: string | null): Promise<ProductScriptLink | null>`
  - `export type ProductFileKind = 'design' | 'keyword' | 'resource'`
  - `export interface ProductFileEntry { path: string; size: number; modifiedAt: string }`
  - `export interface ProductFileView extends ProductFileEntry { kind: ProductFileKind; text: string | null; binary: boolean; truncated: boolean }`
  - `export async function listDesignFiles(config: ConsoleConfig, requirement: string): Promise<ProductFileEntry[]>`
  - `export async function listKeywordFiles(config: ConsoleConfig): Promise<ProductFileEntry[]>`
  - `export async function listResourceFiles(config: ConsoleConfig): Promise<ProductFileEntry[]>`
  - `export async function readProductFile(config: ConsoleConfig, kind: ProductFileKind, path: string): Promise<ProductFileView>`

- [ ] **Step 1: 写失败测试**

`console/test/product-fixtures.ts`（本 task 先建好，Task 6 / 7 复用）：

```ts
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import type { ConsoleConfig } from '../src/config.js';
import { repoRoot, TOKEN } from './helpers.js';

export interface ProductFixture {
  root: string;
  config: ConsoleConfig;
}

export async function createProductFixture(): Promise<ProductFixture> {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-'));
  const write = async (path: string, body: string) => {
    const abs = join(root, path);
    await mkdir(join(abs, '..'), { recursive: true });
    await writeFile(abs, body);
  };

  await write('cases/交易/订单退款/cases.yaml', `- case_code: TC-RF-001
  name: 全额退款后订单状态变为已退款
  path: 退款流程/全额退款
  case_type: 功能用例
  priority: Level1
  content:
    preconditions: [订单已支付]
    steps:
      - step: 调用退款接口
        expected: 退款申请创建成功
  test_point_ids: [TP-RF-001]
  requirement_ids: [REQ-RF-001]
`);
  await write('cases/交易/订单退款/test_TC_RF_001.py', 'def test_refund():\n    assert True\n');
  await write('cases/交易/订单退款/test_misc.py', 'def test_misc():\n    assert True\n');
  await write('specs/交易/订单退款/design.md', '# 退款设计\n\n退款流程设计。\n');
  await write('cases/会员/等级体系/cases.yaml', `- case_code: TC-MB-001
  name: 等级升级
  path: 等级/升级
  case_type: 功能用例
  priority: Level2
  content:
    preconditions: []
    steps: [{ step: 达到升级条件, expected: 等级提升 }]
`);
  await write('specs/会员/等级体系/notes.md', '# 等级体系\n');
  await write('keywords/order.py', 'KEYWORD = True\n');
  await write('resources/data.json', '{"ok":true}\n');

  execFileSync('git', ['init', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'import product'], { cwd: root });

  return {
    root,
    config: loadConfig({
      pluginRoot: repoRoot,
      productRoot: root,
      root: join(root, '.atd'),
      token: TOKEN,
    }),
  };
}
```

`console/test/product-scripts.test.ts`：

```ts
import { createProductFixture } from './product-fixtures.js';
test('links scripts to cases by normalized filename and marks inferred', async () => {
  const fixture = await createProductFixture(); // 建 cases/交易/订单退款/cases.yaml + test_TC_RF_001.py + test_misc.py
  const scripts = await listScripts(fixture.config, '交易/订单退款');
  const linked = scripts.find((item) => item.path.endsWith('test_TC_RF_001.py'));
  const unlinked = scripts.find((item) => item.path.endsWith('test_misc.py'));
  assert.deepEqual(linked?.linkedCaseIds, ['TC-RF-001']);
  assert.equal(linked?.inferred, true);
  assert.deepEqual(unlinked?.linkedCaseIds, []);
});

test('readScript rejects paths outside the requirement cases dir', async () => {
  const fixture = await createProductFixture();
  await assert.rejects(
    () => readScript(fixture.config, '交易/订单退款', 'specs/交易/订单退款/design.md'),
    /invalid_path/,
  );
});

test('readScript flags binary and truncated files', async () => {
  const fixture = await createProductFixture();
  await writeFile(join(fixture.root, 'cases/交易/订单退款/test_big.py'), 'x'.repeat(600 * 1024));
  await writeFile(join(fixture.root, 'cases/交易/订单退款/test_bin.py'), Buffer.from([0, 1, 2]));
  const big = await readScript(fixture.config, '交易/订单退款', 'cases/交易/订单退款/test_big.py');
  assert.equal(big.truncated, true);
  const bin = await readScript(fixture.config, '交易/订单退款', 'cases/交易/订单退款/test_bin.py');
  assert.equal(bin.binary, true);
  assert.equal(bin.text, null);
});
```

`console/test/product-files.test.ts`：

```ts
import { createProductFixture } from './product-fixtures.js';

test('lists nested design files and reads text', async () => {
  const fixture = await createProductFixture();
  const files = await listDesignFiles(fixture.config, '交易/订单退款');
  assert.ok(files.some((file) => file.path === 'specs/交易/订单退款/design.md'));
  const view = await readProductFile(fixture.config, 'design', 'specs/交易/订单退款/design.md');
  assert.equal(view.kind, 'design');
  assert.match(view.text ?? '', /退款设计/);
});

test('rejects kind/path mismatch', async () => {
  const fixture = await createProductFixture();
  await assert.rejects(
    () => readProductFile(fixture.config, 'design', 'cases/交易/订单退款/cases.yaml'),
    /invalid_path/,
  );
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
node --import tsx --test console/test/product-scripts.test.ts
node --import tsx --test console/test/product-files.test.ts
```

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现脚本与文件读取**

`scripts.ts`：

- `TEXT_PREVIEW_LIMIT = 512 * 1024`，`readPreview(abs)` 用 `open` + `read` 只读 `limit + 1` 字节，避免大文件进内存；`truncated = size > limit`；`binary = buffer.subarray(0, Math.min(bytesRead, 8192)).includes(0)`；`text = binary ? null : buffer.subarray(0, Math.min(bytesRead, limit)).toString('utf8')`。
- `listScripts`：`walkFiles(productRoot, `${casesDir}/${requirement}`, { extensions: ['.py'] })` 后过滤 basename 以 `test_` 开头；调用 `listCases(config, requirement)` 收集 `caseCode`，用 `normalizeCaseKey` 匹配 basename 去掉 `test_` 与 `.py` 后的 key；`linkedCaseIds` 存原始 caseCode；`inferred: true`。
- `readScript`：`file` 必须位于 `${casesDir}/${requirement}/` 下、basename 以 `test_` 开头、以 `.py` 结尾；`resolveProductFile` 读取；返回 summary + 预览字段。
- `findScriptForCase`：`caseCode` 为 null 时返回 null；`listScripts` 后找 `linkedCaseIds` 包含该 caseCode 的第一项，返回 `{ path, inferred: true }`。

`files.ts`：

- `KIND_DIR`：`design → specs`、`keyword → keywords`、`resource → resources`。
- `listDesignFiles(config, requirement)` = `walkFiles(productRoot, `${dirs.specs}/${requirement}`)`（不过滤扩展名）。
- `listKeywordFiles` / `listResourceFiles` = `walkFiles(productRoot, dirs.keywords / dirs.resources)`。
- `readProductFile(config, kind, path)`：`path` 必须以 `${KIND_DIR[kind]}/` 开头；`resolveProductFile`；用与 scripts 相同的 `readPreview`；返回 `{ path, size, modifiedAt, kind, text, binary, truncated }`。
- 预览 helper 可放在 `files.ts` 并导出给 `scripts.ts`，避免重复。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
node --import tsx --test console/test/product-scripts.test.ts
node --import tsx --test console/test/product-files.test.ts
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/product console/test/product-scripts.test.ts console/test/product-files.test.ts
git commit -m "feat(console): read product pytest scripts and design files"
```

---

## Task 5: 只读 git 适配

**Files:**
- Create: `console/src/product/git.ts`
- Test: `console/test/product-git.test.ts`

**Interfaces:**
- Consumes: `node:child_process` 的 `execFile`、`node:util` 的 `promisify`。
- Produces:
  - `export interface GitProductState { available: boolean; branch: string | null; error: string | null }`
  - `export interface GitChanges { available: boolean; paths: string[]; error: string | null }`
  - `export async function gitBranch(productRoot: string): Promise<GitProductState>`
  - `export async function gitChangedFiles(productRoot: string, paths: string[]): Promise<GitChanges>`
  - `export async function gitLastCommit(productRoot: string, paths: string[]): Promise<CommitSummary | null>`
  - `export async function gitLog(productRoot: string, paths: string[], limit?: number): Promise<CommitSummary[]>`

- [ ] **Step 1: 写失败测试**

`console/test/product-git.test.ts`：

```ts
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gitBranch,
  gitChangedFiles,
  gitLastCommit,
  gitLog,
} from '../src/product/git.js';

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'atd-product-git-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  await mkdir(join(dir, 'cases', '交易', '订单退款'), { recursive: true });
  await writeFile(join(dir, 'cases', '交易', '订单退款', 'cases.yaml'), '- case_code: TC-1\n');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'add cases'], { cwd: dir });
  return dir;
}

test('non-git root degrades to unavailable without throwing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atd-product-nogit-'));
  const state = await gitBranch(dir);
  assert.equal(state.available, false);
  assert.equal(state.branch, null);
  assert.equal(await gitLastCommit(dir, ['cases']), null);
  const changes = await gitChangedFiles(dir, ['cases']);
  assert.equal(changes.available, false);
  assert.deepEqual(changes.paths, []);
});

test('reports branch, last commit, log, and changed files', async () => {
  const dir = await repo();
  const branch = await gitBranch(dir);
  assert.equal(branch.available, true);
  assert.equal(branch.branch, 'main');

  const commit = await gitLastCommit(dir, ['cases']);
  assert.match(commit?.sha ?? '', /^[0-9a-f]{40}$/);
  assert.equal(commit?.subject, 'add cases');

  const log = await gitLog(dir, ['cases'], 5);
  assert.equal(log.length, 1);

  await writeFile(join(dir, 'cases', '交易', '订单退款', 'cases.yaml'), '- case_code: TC-2\n');
  await writeFile(join(dir, 'cases', '交易', '订单退款', 'new.yaml'), '- case_code: TC-3\n');
  const changes = await gitChangedFiles(dir, ['cases']);
  assert.deepEqual(changes.paths.sort(), [
    'cases/交易/订单退款/cases.yaml',
    'cases/交易/订单退款/new.yaml',
  ]);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test console/test/product-git.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 git 适配**

- 统一 `runGit(productRoot, args)`：`execFileAsync('git', ['-C', productRoot, ...args], { timeout: 5000, maxBuffer: 2 * 1024 * 1024 })`；任何失败返回 `{ ok: false, stdout: '', error: message }`，不抛。
- `gitBranch`：`rev-parse --abbrev-ref HEAD`；失败 → `available:false`。
- `gitChangedFiles`：`status --porcelain=v1 -z --untracked-files=all -- <paths>`；按 `\0` 切分；每条前两位是状态，第三位是空格；状态含 `R` / `C` 时再跳过下一段（旧路径）；只保留 `paths` 前缀内的条目。
- `gitLastCommit` / `gitLog`：`log -1 -n <limit> --format=%H%x1f%h%x1f%cI%x1f%s`；`paths` 非空时追加 `-- <paths>`，空数组表示整个仓库 HEAD。按行与 `\x1f` 解析；空输出返回 null / []。
- `paths` 先去重、过滤空字符串；如果全部不存在，调用方仍可传，git 会忽略不存在的 paths，不得因此报错；失败时返回 unavailable / null。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test console/test/product-git.test.ts`
Expected: PASS（需要环境中有 `git`；本仓已确认 git 2.53）。

- [ ] **Step 5: 提交**

```bash
git add console/src/product/git.ts console/test/product-git.test.ts
git commit -m "feat(console): add read-only git adapter for the product root"
```

---

## Task 6: 需求与产品总览聚合

**Files:**
- Create: `console/src/product/requirements.ts`
- Modify: `console/test/product-fixtures.ts`（仅在需要补字段时）
- Test: `console/test/product-requirements.test.ts`

**Interfaces:**
- Consumes: `walk.ts`、`cases.ts`、`scripts.ts`、`files.ts`、`git.ts`、`config.ts`。
- Produces:
  - `export interface RequirementSummary { id: string; name: string; caseCount: number; draftCount: number | null; publishedCount: number | null; scriptCount: number; unlinkedScriptCount: number; designFileCount: number; hasDesign: boolean; lastCommit: CommitSummary | null; uncommitted: boolean; linkedRun: { projectId: string; runId: string } | null }`
  - `export interface RequirementDetail extends RequirementSummary { designFiles: ProductFileEntry[]; cases: ProductCaseSummary[]; scripts: ProductScriptSummary[]; keywordFiles: ProductFileEntry[]; resourceFiles: ProductFileEntry[]; commits: CommitSummary[]; linkedRuns: { projectId: string; runId: string }[] }`
  - `export interface ProductOverview { productRoot: string; pluginRoot: string; branch: string | null; lastCommit: CommitSummary | null; gitAvailable: boolean; uncommittedCount: number; counts: { requirements: number; cases: number; scripts: number; designFiles: number; keywordFiles: number; resourceFiles: number }; requirements: RequirementSummary[]; warnings: string[] }`
  - `export async function listRequirementIds(config: ConsoleConfig): Promise<string[]>`
  - `export async function listRequirements(config: ConsoleConfig, changedPaths?: string[]): Promise<{ items: RequirementSummary[]; warnings: string[] }>`
  - `export async function getRequirement(config: ConsoleConfig, id: string): Promise<RequirementDetail>`
  - `export async function productOverview(config: ConsoleConfig): Promise<ProductOverview>`

- [ ] **Step 1: 写失败测试**

复用 Task 4 的 `createProductFixture`；若需要额外字段，在 `product-fixtures.ts` 里补，不要另建一份。

`console/test/product-requirements.test.ts`：

```ts
test('lists requirements with case, script, and design counts', async () => {
  const fixture = await createProductFixture();
  const { items } = await listRequirements(fixture.config);
  const refund = items.find((item) => item.id === '交易/订单退款');
  assert.equal(refund?.caseCount, 1);
  assert.equal(refund?.scriptCount, 2);
  assert.equal(refund?.unlinkedScriptCount, 1);
  assert.equal(refund?.designFileCount, 1);
  assert.equal(refund?.hasDesign, true);
  assert.equal(refund?.draftCount, null);
  assert.equal(refund?.publishedCount, null);
  assert.equal(refund?.linkedRun, null);
  assert.ok(refund?.lastCommit?.sha);
});

test('uncommitted changes mark the requirement', async () => {
  const fixture = await createProductFixture();
  await writeFile(join(fixture.root, 'cases/交易/订单退款/new.yaml'), '- case_code: TC-NEW\n');
  const overview = await productOverview(fixture.config);
  const refund = overview.requirements.find((item) => item.id === '交易/订单退款');
  assert.equal(refund?.uncommitted, true);
  assert.equal(overview.uncommittedCount, 1);
});

test('overview reports branch and keyword/resource counts', async () => {
  const fixture = await createProductFixture();
  const overview = await productOverview(fixture.config);
  assert.equal(overview.branch, 'main');
  assert.ok(overview.lastCommit?.sha);
  assert.equal(overview.gitAvailable, true);
  assert.equal(overview.counts.keywordFiles, 1);
  assert.equal(overview.counts.resourceFiles, 1);
  assert.equal(overview.counts.requirements, 2);
});

test('requirement detail includes design, cases, scripts, commits, keywords and resources', async () => {
  const fixture = await createProductFixture();
  const detail = await getRequirement(fixture.config, '交易/订单退款');
  assert.equal(detail.cases.length, 1);
  assert.equal(detail.scripts.length, 2);
  assert.equal(detail.designFiles[0].path, 'specs/交易/订单退款/design.md');
  assert.equal(detail.commits.length, 1);
  assert.equal(detail.keywordFiles[0].path, 'keywords/order.py');
  assert.equal(detail.resourceFiles[0].path, 'resources/data.json');
  assert.deepEqual(detail.linkedRuns, []);
});

test('missing product dirs yields empty requirements and warnings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-empty-'));
  const config = loadConfig({ productRoot: root, root: join(root, '.atd'), token: TOKEN });
  const overview = await productOverview(config);
  assert.deepEqual(overview.requirements, []);
  assert.ok(overview.warnings.length > 0);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test console/test/product-requirements.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现聚合**

`listRequirementIds(config)`：

- cases：递归遍历 `casesDir`；某目录直接包含 `.yaml` / `.yml` 时，该目录相对 `casesDir` 的路径是一个需求 ID。
- specs：递归遍历 `specsDir`；某目录直接包含任意文件时，相对 `specsDir` 的路径是一个需求 ID。
- 合并、去重、`localeCompare(zh-CN)` 排序；跳过隐藏目录。

`listRequirements(config, changedPaths?)`：

- 对每个 ID 计算：`caseFiles` → `listCases`；`scripts` → `listScripts`；`designFiles` → `listDesignFiles`。
- `name = id.split('/').pop() ?? id`。
- `draftCount = null`、`publishedCount = null`（case 生命周期必须来自入库记录；P3 暂缓，P0 不解析 YAML 猜状态）。
- `linkedRun = null`（promotion 暂缓）。
- `lastCommit = await gitLastCommit(productRoot, [cases/<id>, specs/<id>])`；路径不存在也传，git 返回 null。
- `uncommitted`：`changedPaths` 存在时按 `cases/<id>/` / `specs/<id>/` 前缀判断；不存在时调用 `gitChangedFiles(productRoot, [cases/<id>, specs/<id>])`。
- 案例文件读取失败写入 `warnings`，不中断其他需求。

`getRequirement(config, id)`：

- 校验 `id` 非空且经 `normalizeProductRelative`；不存在 → `404 requirement_not_found`。
- 返回 summary + `designFiles`、`cases`（summary）、`scripts`、`keywordFiles`、`resourceFiles`、`commits = gitLog(productRoot, [cases/<id>, specs/<id>], 20)`、`linkedRuns = []`。

`productOverview(config)`：

- `gitBranch`；`lastCommit = gitLastCommit(productRoot, [])`（整个仓库 HEAD）；`changed = gitChangedFiles(productRoot, 四个产品目录)`（用 `productPathExists` 过滤出存在的目录）。
- `listRequirements(config, changed.paths)`。
- `keywordFiles` / `resourceFiles` 全量。
- `counts` 求和；`warnings` 汇总缺失目录（`缺少产品目录 <dir>/`）和 git 错误。
- 不并发跑大量 git 进程；需求循环串行，`git log` 每个需求一次。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test console/test/product-requirements.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/product console/test/product-fixtures.ts console/test/product-requirements.test.ts
git commit -m "feat(console): aggregate product requirements and overview"
```

---

## Task 7: 产品面只读路由

**Files:**
- Create: `console/src/routes/product.ts`
- Modify: `console/src/app.ts`
- Test: `console/test/product-routes.test.ts`

**Interfaces:**
- Consumes: `product/cases.ts`、`product/scripts.ts`、`product/files.ts`、`product/requirements.ts`、`product/paths.ts`。
- Produces（全部 GET，需 token）：
  - `GET /api/product/overview` → `ProductOverview`
  - `GET /api/product/requirements` → `{ items: RequirementSummary[] }`
  - `GET /api/product/requirement?path=<id>` → `RequirementDetail`
  - `GET /api/product/cases?requirement=<id>`（`requirement` 可省略 = 全部）→ `{ items: ProductCaseSummary[]; warnings: string[] }`
  - `GET /api/product/case?requirement=<id>&file=<productRel>&id=<caseId>` → `ProductCaseDetail`（含 `script`）
  - `GET /api/product/script?requirement=<id>&file=<productRel>` → `ProductScriptView`
  - `GET /api/product/file?kind=design|keyword|resource&path=<productRel>` → `ProductFileView`

- [ ] **Step 1: 写失败测试**

`console/test/product-routes.test.ts`：

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createProductFixture } from './product-fixtures.js';
import { TOKEN } from './helpers.js';

test('product routes require the token', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);
  const response = await app.inject({ url: '/api/product/overview' });
  assert.equal(response.statusCode, 401);
  await app.close();
});

test('overview, requirement and case endpoints return product data', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);
  const auth = { 'x-atd-token': TOKEN };

  const overview = await app.inject({ url: '/api/product/overview', headers: auth });
  assert.equal(overview.statusCode, 200);
  assert.equal(overview.json().branch, 'main');

  const requirement = await app.inject({
    url: `/api/product/requirement?path=${encodeURIComponent('交易/订单退款')}`,
    headers: auth,
  });
  assert.equal(requirement.statusCode, 200);
  assert.equal(requirement.json().id, '交易/订单退款');

  const caseDetail = await app.inject({
    url:
      '/api/product/case?requirement=' +
      encodeURIComponent('交易/订单退款') +
      '&file=' +
      encodeURIComponent('cases/交易/订单退款/cases.yaml') +
      '&id=' +
      encodeURIComponent('TC-RF-001'),
    headers: auth,
  });
  assert.equal(caseDetail.statusCode, 200);
  assert.equal(caseDetail.json().script.path, 'cases/交易/订单退款/test_TC_RF_001.py');

  await app.close();
});

test('traversal and kind/path mismatch are rejected', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);
  const auth = { 'x-atd-token': TOKEN };

  const traversal = await app.inject({
    url: `/api/product/requirement?path=${encodeURIComponent('../etc/passwd')}`,
    headers: auth,
  });
  assert.equal(traversal.statusCode, 400);
  assert.equal(traversal.json().error, 'invalid_path');

  const mismatch = await app.inject({
    url: `/api/product/file?kind=design&path=${encodeURIComponent('cases/交易/订单退款/cases.yaml')}`,
    headers: auth,
  });
  assert.equal(mismatch.statusCode, 400);

  await app.close();
});

test('empty product root returns an empty overview', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-empty-routes-'));
  const config = loadConfig({ productRoot: root, root: join(root, '.atd'), token: TOKEN });
  const app = buildServer(config);
  const response = await app.inject({
    url: '/api/product/overview',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().requirements, []);
  await app.close();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test console/test/product-routes.test.ts`
Expected: FAIL，路由 404。

- [ ] **Step 3: 实现路由并注册**

`routes/product.ts`：

- 查询参数 helper：
  ```ts
  function requiredQuery(request: FastifyRequest, name: string): string {
    const value = (request.query as Record<string, unknown>)[name];
    if (typeof value !== 'string' || value === '') {
      throw new HttpError(400, 'invalid_request', `missing ${name}`);
    }
    return value;
  }
  function optionalQuery(...): string | undefined
  ```
- `/api/product/case`：`readCase` 后用 `findScriptForCase` 补 `script`。
- `/api/product/file`：`kind` 必须是 `design | keyword | resource`。
- `/api/product/cases`：`requirement` 可省略。
- 所有 `HttpError` 由 `app.setErrorHandler` 转 JSON。
- `app.ts` 注册：
  ```ts
  import { productRoutes } from './routes/product.js';
  app.register(async (instance) => {
    await productRoutes(instance, config);
  });
  ```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test console/test/product-routes.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/src/routes/product.ts console/src/app.ts console/test/product-routes.test.ts
git commit -m "feat(console): expose product repository read-only API"
```

---

## Task 8: 前端产品 API 类型与 endpoints

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/api/endpoints.ts`
- Test: `console/web/src/api/product-api.test.ts`

**Interfaces:**
- Consumes: `apiGet`。
- Produces（类型与 Task 3/4/6 的服务端结构一致）：
  - `ProductDirsView`
  - `CommitSummary`
  - `ProductFileEntry` / `ProductFileView`
  - `ProductCaseSummary` / `ProductCaseStep` / `ProductScriptLink` / `ProductCaseDetail`
  - `ProductScriptSummary` / `ProductScriptView`
  - `RequirementSummary` / `RequirementDetail`
  - `ProductOverview`
  - `getProductOverview()`
  - `getProductRequirements()`
  - `getProductRequirement(path)`
  - `getProductCases(requirement?)`
  - `getProductCase(requirement, file, id)`
  - `getProductScript(requirement, file)`
  - `getProductFile(kind, path)`

- [ ] **Step 1: 写失败测试**

`console/web/src/api/product-api.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import {
  getProductCase,
  getProductRequirement,
  getProductOverview,
} from './endpoints';

describe('product API', () => {
  it('loads the overview', async () => {
    server.use(
      http.get('/api/product/overview', () =>
        HttpResponse.json({
          productRoot: '/product',
          pluginRoot: '/plugin',
          branch: 'main',
          lastCommit: null,
          gitAvailable: true,
          uncommittedCount: 0,
          counts: {
            requirements: 0, cases: 0, scripts: 0,
            designFiles: 0, keywordFiles: 0, resourceFiles: 0,
          },
          requirements: [],
          warnings: [],
        }),
      ),
    );
    const data = await getProductOverview();
    expect(data.productRoot).toBe('/product');
    expect(data.branch).toBe('main');
  });

  it('encodes Chinese requirement paths and file names', async () => {
    const seen: string[] = [];
    server.use(
      http.get('/api/product/requirement', ({ request }) => {
        seen.push(request.url);
        return HttpResponse.json({
          id: '交易/订单退款', name: '订单退款', caseCount: 0,
          draftCount: null, publishedCount: null, scriptCount: 0,
          unlinkedScriptCount: 0, designFileCount: 0, hasDesign: false,
          lastCommit: null, uncommitted: false, linkedRun: null,
          designFiles: [], cases: [], scripts: [], keywordFiles: [],
          resourceFiles: [], commits: [], linkedRuns: [],
        });
      }),
    );
    await getProductRequirement('交易/订单退款');
    expect(seen[0]).toContain('path=%E4%BA%A4%E6%98%93%2F%E8%AE%A2%E5%8D%95%E9%80%80%E6%AC%BE');
  });

  it('loads a case with file and id query params', async () => {
    server.use(
      http.get('/api/product/case', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('requirement')).toBe('交易/订单退款');
        expect(url.searchParams.get('file')).toBe('cases/交易/订单退款/cases.yaml');
        return HttpResponse.json({
          id: 'TC-RF-001', caseCode: 'TC-RF-001', title: '退款',
          modulePath: '退款流程', caseType: '功能用例', priority: 'Level1',
          testMethod: '—', status: null, tags: [], file: 'cases/交易/订单退款/cases.yaml',
          legacy: false, requirement: '交易/订单退款', preconditions: [],
          steps: [], postconditions: [], testData: [], requirementIds: [],
          testPointIds: [], designMethod: null, demandId: null,
          extensionFields: {}, raw: '', script: null,
        });
      }),
    );
    const detail = await getProductCase(
      '交易/订单退款',
      'cases/交易/订单退款/cases.yaml',
      'TC-RF-001',
    );
    expect(detail.id).toBe('TC-RF-001');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/api/product-api.test.ts`
Expected: FAIL，类型/函数不存在。

- [ ] **Step 3: 实现类型与 endpoints**

- 在 `types.ts` 追加 Interfaces 中的类型，字段名与服务端完全一致（camelCase 已是服务端返回结构，不需要转换）。
- `endpoints.ts`：
  ```ts
  export function getProductOverview(): Promise<ProductOverview> {
    return apiGet('/api/product/overview');
  }
  export function getProductRequirement(path: string): Promise<RequirementDetail> {
    return apiGet(`/api/product/requirement?${new URLSearchParams({ path })}`);
  }
  ```
  其余同理；`requirement` 可选时省略空参数。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test -- src/api/product-api.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/api console/web/src/api/product-api.test.ts
git commit -m "feat(console-web): add product API types and endpoints"
```

---

## Task 9: 产品页用例浏览

**Files:**
- Create: `console/web/src/features/product/tree.ts`
- Create: `console/web/src/features/product/copy.ts`
- Create: `console/web/src/features/product/ProductCaseTree.tsx`
- Create: `console/web/src/features/product/ProductCaseList.tsx`
- Create: `console/web/src/features/product/ProductPage.tsx`
- Create: `console/web/src/features/product/index.ts`
- Modify: `console/web/src/app/routes.tsx`
- Test: `console/web/src/features/product/tree.test.ts`
- Test: `console/web/src/features/product/product-page.test.tsx`

**Interfaces:**
- Consumes: `getProductOverview`、`getProductCases`、`getProductCase`（Task 10 使用）、`getProductScript`（Task 10 使用）。
- Produces:
  - `export interface ProductTreeNode { id: string; label: string; count: number; requirementId: string | null; children: ProductTreeNode[] }`
  - `export function buildProductTree(requirements: RequirementSummary[], cases: ProductCaseSummary[], casesDir: string): ProductTreeNode`
  - `export function filterCases(cases: ProductCaseSummary[], query: string): ProductCaseSummary[]`
  - `export async function copyText(text: string): Promise<boolean>`
  - `export function ProductPage()`

- [ ] **Step 1: 写失败测试**

`console/web/src/features/product/tree.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { buildProductTree } from './tree';
import type { ProductCaseSummary, RequirementSummary } from '../../api/types';

const requirement = (id: string, caseCount: number): RequirementSummary => ({
  id, name: id.split('/').pop() ?? id, caseCount,
  draftCount: null, publishedCount: null, scriptCount: 0,
  unlinkedScriptCount: 0, designFileCount: 0, hasDesign: false,
  lastCommit: null, uncommitted: false, linkedRun: null,
});

const testCase = (id: string, modulePath: string): ProductCaseSummary => ({
  id, caseCode: id, title: id, modulePath, caseType: '功能用例',
  priority: 'Level1', testMethod: '—', status: null, tags: [],
  file: `cases/交易/订单退款/${id}.yaml`, legacy: false,
});

describe('buildProductTree', () => {
  it('groups requirements by category and modules under the selected requirement', () => {
    const tree = buildProductTree(
      [requirement('交易/订单退款', 2), requirement('会员/等级体系', 1)],
      [testCase('TC-1', '退款流程/全额退款'), testCase('TC-2', '退款金额')],
      'cases',
    );
    expect(tree.label).toBe('cases/');
    expect(tree.count).toBe(3);
    const trade = tree.children.find((node) => node.label === '交易');
    expect(trade?.children[0].requirementId).toBe('交易/订单退款');
    expect(trade?.children[0].children[0].label).toBe('退款流程');
  });
});
```

`console/web/src/features/product/product-page.test.tsx`：

```tsx
import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ProductPage } from './ProductPage';

const overview = {
  productRoot: '/product', pluginRoot: '/plugin', branch: 'main',
  lastCommit: null, gitAvailable: true, uncommittedCount: 0,
  counts: { requirements: 1, cases: 1, scripts: 1, designFiles: 0, keywordFiles: 0, resourceFiles: 0 },
  requirements: [{
    id: '交易/订单退款', name: '订单退款', caseCount: 1,
    draftCount: null, publishedCount: null, scriptCount: 1,
    unlinkedScriptCount: 0, designFileCount: 0, hasDesign: false,
    lastCommit: null, uncommitted: false, linkedRun: null,
  }],
  warnings: [],
};

const cases = [{
  id: 'TC-RF-001', caseCode: 'TC-RF-001', title: '全额退款后订单状态变为已退款',
  modulePath: '退款流程', caseType: '功能用例', priority: 'Level1',
  testMethod: '—', status: null, tags: [],
  file: 'cases/交易/订单退款/cases.yaml', legacy: false,
}];

describe('ProductPage', () => {
  it('browses requirements and lists cases', async () => {
    server.use(
      http.get('/api/product/overview', () => HttpResponse.json(overview)),
      http.get('/api/product/cases', () => HttpResponse.json({ items: cases, warnings: [] })),
    );
    renderWithProviders(<ProductPage />, { route: '/product' });

    expect(await screen.findByRole('heading', { name: '产品' })).toBeInTheDocument();
    expect(await screen.findByText('交易')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /订单退款/ }));
    expect(await screen.findByText('TC-RF-001')).toBeInTheDocument();
    expect(screen.getByText('全额退款后订单状态变为已退款')).toBeInTheDocument();
    expect(screen.getByText('未关联')).toBeInTheDocument();
  });

  it('filters the case list by id or title', async () => {
    server.use(
      http.get('/api/product/overview', () => HttpResponse.json(overview)),
      http.get('/api/product/cases', () => HttpResponse.json({ items: cases, warnings: [] })),
    );
    renderWithProviders(<ProductPage />, { route: '/product' });
    fireEvent.click(await screen.findByRole('button', { name: /订单退款/ }));
    const search = await screen.findByLabelText('搜索用例');
    fireEvent.change(search, { target: { value: '不存在' } });
    expect(screen.queryByText('TC-RF-001')).not.toBeInTheDocument();
  });

  it('renders an empty product state', async () => {
    server.use(
      http.get('/api/product/overview', () =>
        HttpResponse.json({ ...overview, requirements: [], counts: { ...overview.counts, requirements: 0 } }),
      ),
    );
    renderWithProviders(<ProductPage />, { route: '/product' });
    expect(await screen.findByText('产品根没有可浏览的正式产物')).toBeInTheDocument();
    expect(screen.getByText(/cases\//)).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
npm --prefix console/web test -- src/features/product/tree.test.ts
npm --prefix console/web test -- src/features/product/product-page.test.tsx
```

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现产品页用例浏览**

`tree.ts`：

- 根节点：`id: 'root'`、`label: casesDir + '/'`（如 `cases/`）、`count = sum(requirement.caseCount)`。
- 按需求 ID 的 `/` 分段建立类别节点；类别节点 `requirementId: null`，计数为子树之和。
- 需求节点 `id = 'req:' + id`、`label = 最后一段`、`count = requirement.caseCount`、`requirementId = id`。
- 若传入的 `cases` 属于某需求，在该需求下按 `modulePath.split('/')` 插入模块节点：`id = 'mod:' + requirementId + '/' + 模块路径`、`requirementId = requirementId`、`count` 为叶子数，`children` 继续嵌套。
- 排序：类别与需求按 `localeCompare('zh-CN')`，模块按插入路径排序。

`ProductPage`：

- `useSearchParams` 保留 `tab`、`req`、`case`。
- 顶部 `PageHeader`：标题「产品」，描述「仓库根目录是合入后的产品当前态。默认按仓库用例结构浏览；文本用例与 pytest 脚本可随时切换。」
- 操作：branch Badge（`main` / `git 不可用`）+「复制仓库路径」按钮（`copyText(overview.productRoot)`）。
- `copy.ts`：优先 `navigator.clipboard.writeText`；失败时创建临时 `<textarea>` + `document.execCommand('copy')`，返回布尔值。
- `Tabs`：`cases` 用例 / `health` 需求健康；`health` 内容在 Task 11 接入，先渲染 `EmptyState`「需求健康即将上线」。
- `cases` 布局：`grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]`。
- 左栏 `Card` 包 `ProductCaseTree`；右栏在有选中用例时由 Task 10 的 `CaseDetail` 替换（Task 9 先用占位 `EmptyState`「选择用例查看详情」），否则显示 `ProductCaseList`。
- 选择需求：`setParams({ tab: 'cases', req: id })` 并 `useQuery(['product-cases', id], () => getProductCases(id))`；选择根/类别时清空 `req`，拉取全部 `getProductCases()`。
- 列表：`ProductCaseList` 渲染 `<table>`；列：编号（按钮）、标题、模块、优先级、状态（固定「未知」+ title「未关联运行，生命周期未知」）、最近执行（固定「未关联」）。上方搜索框 `aria-label="搜索用例"`，用 `filterCases` 过滤 `id/title/modulePath`。
- 点击用例：`setParams({ tab: 'cases', req, case: id })`。
- 空态：overview 无需求时显示 `EmptyState`「产品根没有可浏览的正式产物」，描述包含 `productRoot` 与 `cases/` 路径提示。
- 错误：`ErrorState` + 重试。

`routes.tsx` 增加 `<Route path="/product" element={<ProductPage />} />`（需求详情路由在 Task 11）。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
npm --prefix console/web test -- src/features/product/tree.test.ts
npm --prefix console/web test -- src/features/product/product-page.test.tsx
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/features/product console/web/src/app/routes.tsx
git commit -m "feat(console-web): add product case browser"
```

---

## Task 10: 用例详情：结构化 / YAML / pytest

**Files:**
- Create: `console/web/src/features/product/CodeBlock.tsx`
- Create: `console/web/src/features/product/YamlView.tsx`
- Create: `console/web/src/features/product/ProductCaseDetail.tsx`
- Create: `console/web/src/features/product/ScriptPane.tsx`
- Modify: `console/web/src/features/product/ProductPage.tsx`
- Test: `console/web/src/features/product/product-case-detail.test.tsx`

**Interfaces:**
- Consumes: `getProductCase`、`getProductScript`、`ProductCaseSummary`、`ProductCaseDetail`、`ProductScriptView`、`copyText`（Task 9）。
- Produces:
  - `export interface HighlightToken { text: string; kind: 'plain' | 'comment' | 'string' | 'keyword' }`
  - `export function tokenizePythonLine(line: string): HighlightToken[]`
  - `export function CodeBlock({ code, startLine = 1, language = 'text' }: { code: string; startLine?: number; language?: 'python' | 'yaml' | 'text' })`
  - `export function YamlView({ source }: { source: string })`
  - `export function ProductCaseDetail({ requirement, summary, onBack }: { requirement: string; summary: ProductCaseSummary; onBack: () => void })`

- [ ] **Step 1: 写失败测试**

`console/web/src/features/product/product-case-detail.test.tsx`：

```tsx
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ProductCaseDetail } from './ProductCaseDetail';
import { tokenizePythonLine } from './CodeBlock';

const summary = {
  id: 'TC-RF-001', caseCode: 'TC-RF-001', title: '全额退款后订单状态变为已退款',
  modulePath: '退款流程', caseType: '功能用例', priority: 'Level1',
  testMethod: '—', status: null, tags: [], file: 'cases/交易/订单退款/cases.yaml',
  legacy: false,
};

const detail = {
  ...summary, requirement: '交易/订单退款',
  preconditions: ['订单已支付', '订单未超过售后期'],
  steps: [{ action: '调用退款接口', expected: '退款申请创建成功' }],
  postconditions: [], testData: [{ amount: 199 }],
  requirementIds: ['REQ-RF-001'], testPointIds: ['TP-RF-001'],
  designMethod: '等价类', demandId: null, extensionFields: {},
  raw: '- case_code: TC-RF-001\n  name: 全额退款后订单状态变为已退款\n',
  script: { path: 'cases/交易/订单退款/test_TC_RF_001.py', inferred: true },
};

describe('ProductCaseDetail', () => {
  it('renders structured fields and the YAML view', async () => {
    server.use(
      http.get('/api/product/case', () => HttpResponse.json(detail)),
      http.get('/api/product/script', () =>
        HttpResponse.json({
          path: detail.script.path, size: 10, modifiedAt: '2026-12-05T00:00:00Z',
          linkedCaseIds: ['TC-RF-001'], inferred: true,
          text: 'def test_refund():\n    assert True\n', binary: false, truncated: false,
        }),
      ),
    );
    renderWithProviders(
      <ProductCaseDetail
        requirement="交易/订单退款"
        summary={summary}
        onBack={() => {}}
      />,
    );

    expect(await screen.findByText('订单已支付')).toBeInTheDocument();
    expect(screen.getByText('调用退款接口')).toBeInTheDocument();
    expect(screen.getByText('退款申请创建成功')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'YAML' }));
    expect(screen.getByText(/case_code: TC-RF-001/)).toBeInTheDocument();
  });

  it('shows inferred script and copies its path', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    server.use(
      http.get('/api/product/case', () => HttpResponse.json(detail)),
      http.get('/api/product/script', () =>
        HttpResponse.json({
          path: detail.script.path, size: 10, modifiedAt: '2026-12-05T00:00:00Z',
          linkedCaseIds: ['TC-RF-001'], inferred: true,
          text: 'def test_refund():\n    assert True\n', binary: false, truncated: false,
        }),
      ),
    );
    renderWithProviders(
      <ProductCaseDetail requirement="交易/订单退款" summary={summary} onBack={() => {}} />,
    );
    fireEvent.click(await screen.findByRole('tab', { name: '脚本' }));
    expect(await screen.findByText('按命名推断')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '复制路径' }));
    expect(writeText).toHaveBeenCalledWith(detail.script.path);
  });

  it('shows a legacy banner for legacy cases', async () => {
    server.use(
      http.get('/api/product/case', () =>
        HttpResponse.json({ ...detail, legacy: true, caseCode: null }),
      ),
    );
    renderWithProviders(
      <ProductCaseDetail requirement="交易/订单退款" summary={{ ...summary, legacy: true }} onBack={() => {}} />,
    );
    expect(await screen.findByText(/需导入 \/ 需迁移/)).toBeInTheDocument();
  });

  it('tokenizes Python keywords, strings, and comments', () => {
    expect(tokenizePythonLine('def test_refund():  # smoke')).toEqual([
      { text: 'def', kind: 'keyword' },
      { text: ' test_refund():  ', kind: 'plain' },
      { text: '# smoke', kind: 'comment' },
    ]);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/features/product/product-case-detail.test.tsx`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现详情组件**

- `CodeBlock`：等宽字体、横向滚动、行号；每行一个 `<span>`，行号 `aria-hidden`；顶部或右上「复制」按钮调用 `copyText`。
  - `tokenizePythonLine(line)` 用单遍扫描：`#` 到行尾为 `comment`；`'...'` / `"..."`（含转义）为 `string`；标识符命中 `def,class,return,import,from,assert,if,elif,else,for,while,in,not,and,or,is,None,True,False,with,as,try,except,finally,raise,pass,lambda,yield,async,await` 时，整词为 `keyword`；其余为 `plain`。不追求完整 Python 语法，只做可读高亮。
  - `language === 'python'` 时渲染 token spans；`yaml` / `text` 按整行纯文本；不做 HTML 注入。
- `YamlView`：`<pre>` + 行号；不解析、不执行；内容用 `textContent` 渲染，避免 HTML 注入。
- `ProductCaseDetail`：
  - `useQuery(['product-case', requirement, file, id], () => getProductCase(...))`。
  - 顶部「返回列表」按钮、标题、`caseCode`、优先级、模块、tags；状态固定显示「未知」并附 title「未关联运行，生命周期未知」。
  - Tabs：`document` 文本用例 / `yaml` YAML / `script` 脚本（脚本 tab 仅在有 `script` 时出现；没有脚本仍可显示空态）。
  - 文本用例：前置条件列表、测试数据（`JSON.stringify` 的只读 `<pre>`）、步骤表（# / 操作 / 预期）、追溯（需求 ID / 测试点 ID / 设计方法）、来源文件路径 + 复制。
  - legacy：顶部 warning 条「legacy Case YAML，需导入 / 需迁移」；结构化区可只显示原文。
  - 脚本：`ScriptPane` 用 `getProductScript(requirement, script.path)`；显示路径、`按命名推断` Badge、`<CodeBlock language="python">`；`binary` → 「无法预览二进制文件」，`truncated` → 「文件过大，仅显示前 512KB」；无脚本 → `EmptyState`「该用例没有关联脚本」。
- `ProductPage` 在 `case` 参数存在时渲染 `ProductCaseDetail`，`onBack` 清除 `case` 参数。
- `CodeBlock` 的复制按钮调用 Task 9 的 `copyText`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test -- src/features/product/product-case-detail.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/features/product
git commit -m "feat(console-web): render product case detail, YAML and pytest"
```

---

## Task 11: 需求健康与需求详情页

**Files:**
- Create: `console/web/src/features/product/HealthTab.tsx`
- Create: `console/web/src/features/product/RequirementPage.tsx`
- Create: `console/web/src/features/product/FilePreview.tsx`
- Create: `console/web/src/features/product/MarkdownPreview.tsx`
- Modify: `console/web/src/features/product/ProductPage.tsx`
- Modify: `console/web/src/features/product/index.ts`
- Modify: `console/web/src/app/routes.tsx`
- Test: `console/web/src/features/product/health-tab.test.tsx`
- Test: `console/web/src/features/product/requirement-page.test.tsx`

**Interfaces:**
- Consumes: `ProductOverview`、`RequirementDetail`、`getProductFile`、`getProductRequirement`、`getProductScript`、`CodeBlock`、`ProductCaseList`、`ProductCaseDetail`。
- Produces:
  - `export function HealthTab({ overview }: { overview: ProductOverview })`
  - `export function RequirementPage()`
  - `export function FilePreview({ kind, path }: { kind: ProductFileKind; path: string })`
  - `export function MarkdownPreview({ source }: { source: string })`

- [ ] **Step 1: 写失败测试**

`console/web/src/features/product/health-tab.test.tsx`：

```tsx
const baseRequirement = {
  caseCount: 0, draftCount: null, publishedCount: null, scriptCount: 0,
  unlinkedScriptCount: 0, designFileCount: 0, hasDesign: false,
  lastCommit: null, uncommitted: false, linkedRun: null,
};

const overviewWithSignals = {
  productRoot: '/product', pluginRoot: '/plugin', branch: 'main',
  lastCommit: null, gitAvailable: true, uncommittedCount: 0,
  counts: { requirements: 2, cases: 2, scripts: 1, designFiles: 1, keywordFiles: 0, resourceFiles: 0 },
  requirements: [
    { ...baseRequirement, id: '交易/订单退款', name: '订单退款', caseCount: 1, scriptCount: 1, unlinkedScriptCount: 1, uncommitted: true },
    { ...baseRequirement, id: '会员/等级体系', name: '等级体系', caseCount: 1, hasDesign: true, designFileCount: 1 },
  ],
  warnings: [],
};

it('summarizes and filters requirements by health signals', async () => {
  server.use(http.get('/api/product/overview', () => HttpResponse.json(overviewWithSignals)));
  renderWithProviders(<HealthTab overview={overviewWithSignals} />, { route: '/product?tab=health' });
  expect(screen.getByText('需求总数')).toBeInTheDocument();
  expect(screen.getByText('交易/订单退款')).toBeInTheDocument();
  expect(screen.getByText('缺少设计文档')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: '缺设计文档' }));
  expect(screen.queryByText('会员/等级体系')).not.toBeInTheDocument();
});
```

`console/web/src/features/product/requirement-page.test.tsx`：

```tsx
import { MarkdownPreview } from './MarkdownPreview';

const requirementDetail = {
  id: '交易/订单退款', name: '订单退款', caseCount: 1,
  draftCount: null, publishedCount: null, scriptCount: 1,
  unlinkedScriptCount: 0, designFileCount: 1, hasDesign: true,
  lastCommit: null, uncommitted: false, linkedRun: null,
  designFiles: [{ path: 'specs/交易/订单退款/design.md', size: 12, modifiedAt: '2026-12-05T00:00:00Z' }],
  cases: [], scripts: [], keywordFiles: [], resourceFiles: [], commits: [], linkedRuns: [],
};

it('shows requirement tabs and previews a design file', async () => {
  server.use(
    http.get('/api/product/requirement', () => HttpResponse.json(requirementDetail)),
    http.get('/api/product/file', () =>
      HttpResponse.json({
        path: 'specs/交易/订单退款/design.md', size: 12,
        modifiedAt: '2026-12-05T00:00:00Z', kind: 'design',
        text: '# 退款设计\n', binary: false, truncated: false,
      }),
    ),
  );
  renderWithProviders(
    <RequirementPage />,
    { route: '/product/requirement?path=' + encodeURIComponent('交易/订单退款') },
  );
  expect(await screen.findByRole('heading', { name: '交易/订单退款' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: '设计' }));
  fireEvent.click(await screen.findByText(/design\.md/));
  expect(await screen.findByRole('heading', { name: '退款设计' })).toBeInTheDocument();
});

it('shows the linked-runs empty state', async () => {
  server.use(http.get('/api/product/requirement', () => HttpResponse.json(requirementDetail)));
  renderWithProviders(
    <RequirementPage />,
    { route: '/product/requirement?path=' + encodeURIComponent('交易/订单退款') },
  );
  fireEvent.click(await screen.findByRole('tab', { name: '关联运行' }));
  expect(await screen.findByText('暂无关联运行')).toBeInTheDocument();
});

it('renders markdown headings, bullets, and fenced code', () => {
  renderWithProviders(
    <MarkdownPreview source={'# 退款设计\n\n- 前置条件\n\n```py\nprint(1)\n```\n'} />,
  );
  expect(screen.getByRole('heading', { name: '退款设计' })).toBeInTheDocument();
  expect(screen.getByText('前置条件')).toBeInTheDocument();
  expect(screen.getByText('print(1)')).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:
```bash
npm --prefix console/web test -- src/features/product/health-tab.test.tsx
npm --prefix console/web test -- src/features/product/requirement-page.test.tsx
```

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现健康页与需求详情**

`HealthTab`：

- 顶部 4 个统计卡：需求总数、正式用例数、pytest 脚本数、未提交文件数（来自 `overview.counts` / `overview.uncommittedCount`）。
- 筛选 Tabs：全部 / 有未提交改动 / 缺设计文档 / 脚本未关联。
- 搜索框：需求路径、用例编号/标题由 overview 不含用例，故 P0 只按需求路径与脚本数筛选；用例级搜索在产品页用例列表里做。搜索框 `aria-label="搜索需求"`。
- 表格列：需求、用例（总数 / 未知）、脚本（覆盖 / 未关联）、设计、最近提交、未提交、关联运行。
  - 草稿/已发布：`draftCount`/`publishedCount` 为 null 时显示「未知」。
  - 最近提交：`shortSha · 时间` 或「未提交」/「—」。
  - 关联运行：`linkedRun` 为 null → 「未关联」。
- 点击行导航到 `/product/requirement?path=<id>`（用 `<Link>` 或 `useNavigate`；测试用 `text` 即可）。

`RequirementPage`：

- `useSearchParams` 读取 `path`；缺失 → `EmptyState`「缺少需求路径」。
- `useQuery(['product-requirement', path], () => getProductRequirement(path))`。
- 头部：`PageHeader` 标题 `detail.id`，描述：需求路径、健康摘要（`caseCount` 用例 / `scriptCount` 脚本 / 设计文件数）、最近提交、关联运行（未关联）。
- Tabs：`design` 设计 / `cases` 用例 / `scripts` 脚本 / `assets` 关键字与资源 / `commits` 提交历史 / `runs` 关联运行。
- 设计：左列 `designFiles` 列表（路径、大小、修改时间），点击选中；右列 `FilePreview kind="design" path=...`。
  - `FilePreview` 读取 `getProductFile`；`.md` 用 `MarkdownPreview`（只支持标题、无序列表、围栏代码、段落，不解析内联 HTML）；`.json` 成功解析时用 `JSON.stringify(value, null, 2)` 包在 `CodeBlock language="text"`，失败回退原文；其他扩展名用 `<pre>` 原文。
  - `binary` → 「无法预览二进制文件」；`truncated` → 「文件过大，仅显示前 512KB」。
- 用例：`ProductCaseList` + 选中后 `ProductCaseDetail`；搜索沿用列表内搜索。
- 脚本：`scripts` 分两组（已关联 / 未关联），每行显示路径与「按命名推断」；点击用 `getProductScript` 读取并 `CodeBlock` 展示。
- 关键字与资源：`keywordFiles`、`resourceFiles` 两组列表；点击 `FilePreview kind="keyword" | "resource"`。
- 提交历史：表格（SHA、时间、说明）；`commits` 为空 → 「暂无提交记录」。
- 关联运行：`linkedRuns` 为空 → `EmptyState`「暂无关联运行」，描述「入库功能暂缓；当前只从入库记录建立运行与需求的关联」。
- 所有文件读取错误用 `ErrorState`。

`ProductPage`：`tab=health` 时渲染 `<HealthTab overview={data} />`，替换 Task 9 的占位。
`routes.tsx`：增加 `<Route path="/product/requirement" element={<RequirementPage />} />`。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
npm --prefix console/web test -- src/features/product/health-tab.test.tsx
npm --prefix console/web test -- src/features/product/requirement-page.test.tsx
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/features/product console/web/src/app/routes.tsx
git commit -m "feat(console-web): add requirement health and requirement detail pages"
```

---

## Task 12: 导航、全宽布局与命令面板

**Files:**
- Modify: `console/web/src/app/Layout.tsx`
- Modify: `console/web/src/app/Sidebar.tsx`
- Modify: `console/web/src/app/Topbar.tsx`
- Modify: `console/web/src/app/CommandPalette.tsx`
- Modify: `console/web/src/app/routes.tsx`
- Delete: `console/web/src/features/assets/ArtifactLibraryPage.tsx`
- Modify: `console/web/src/features/assets/index.tsx`
- Modify: `console/web/src/features/assets/assets.test.tsx`
- Modify: `console/web/src/app/routes.test.tsx`
- Modify: `console/web/src/app/App.test.tsx`

**Interfaces:**
- Consumes: `ProductPage`、`RequirementPage`、`GuidePage`。
- Produces:
  - 默认路由 `/` → `/runs`（P1 会改为 `/workbench`）。
  - `/guide` → `GuidePage`。
  - `/product` → `ProductPage`；`/product/requirement` → `RequirementPage`。
  - `/artifacts` → 重定向 `/runs`。
  - 侧栏品牌「灵测平台 / 本地工作台」；导航组：工作（运行、产品）、能力（Agent、技能、规则）、帮助（指引）、设置。
  - 命令面板条目：运行、产品、Agent、技能、规则、指引、设置。

- [ ] **Step 1: 写失败测试**

更新 `console/web/src/app/routes.test.tsx`：

```tsx
it('lands on the run list and marks the product nav active', async () => {
  renderUi(<App />, '/');
  expect(await screen.findByRole('heading', { name: '运行列表' })).toBeInTheDocument();
});

it('opens the product page from the sidebar', async () => {
  server.use(
    http.get('/api/product/overview', () => HttpResponse.json(emptyOverview)),
  );
  renderUi(<App />, '/runs');
  fireEvent.click(screen.getByRole('link', { name: '产品' }));
  expect(await screen.findByRole('heading', { name: '产品' })).toBeInTheDocument();
});

it('does not offer the retired artifact library', () => {
  renderUi(<App />, '/runs');
  fireEvent.keyDown(window, { key: 'k', metaKey: true });
  const dialog = screen.getByRole('dialog', { name: '命令面板' });
  expect(within(dialog).queryByText('产物库')).not.toBeInTheDocument();
  expect(within(dialog).getByText('产品')).toBeInTheDocument();
});

it('uses a full-width content wrapper', () => {
  const { container } = renderUi(<App />, '/runs');
  const wrapper = container.querySelector('main > div');
  expect(wrapper?.className).toContain('w-full');
  expect(wrapper?.className).not.toContain('max-w-[1120px]');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/app/routes.test.tsx`
Expected: FAIL，默认仍是指引、导航没有产品、命令面板仍有产物库。

同时更新现有 `routes.test.tsx` 的旧断言：导航标签「运行列表」改为「运行」，命令面板「产物库」改为「产品」，并移除 `ArtifactLibraryPage` 的导出断言。更新 `App.test.tsx` 的顶层分组断言为 `工作`、`能力`、`帮助`、`设置`，并断言侧栏包含 `产品`。

- [ ] **Step 3: 实现导航与全宽布局**

- `Layout.tsx`：`<div className="w-full px-5 py-8 sm:px-8 lg:px-10">{children}</div>`，删除 `mx-auto max-w-[1120px]`。
- `Sidebar.tsx`：品牌行改为「灵测平台 / 本地工作台」；`GROUPS` 按 Interfaces 调整；移除 `产物库`；设置仍固定在底部。
- `Topbar.tsx`：`pageLabel` 增加 `/product/requirement` → 需求详情、`/product` → 产品、`/guide` → 帮助；默认路径返回「工作台」。
- `CommandPalette.tsx`：`PALETTE_ROUTES` 改为运行、产品、Agent、技能、规则、指引、设置；移除产物库。
- `routes.tsx`：`import { Navigate } from 'react-router-dom'`；按 Interfaces 配置路由。
- 删除 `ArtifactLibraryPage.tsx`，从 `features/assets/index.tsx` 移除导出；删除 `assets.test.tsx` 中 `ArtifactLibraryPage` 的 describe 与 import。若其他文件仍引用，按类型检查报错清理。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
npm --prefix console/web test -- src/app/routes.test.tsx
npm --prefix console/web test -- src/features/assets/assets.test.tsx
npm --prefix console/web run build
```

Expected: PASS，web build 通过。

- [ ] **Step 5: 提交**

```bash
git add console/web/src
git commit -m "feat(console-web): restructure navigation and use full-width layout"
```

---

## Task 13: 设置页展示工作区与 git 信息

**Files:**
- Modify: `console/web/src/api/types.ts`
- Modify: `console/web/src/features/settings/SettingsPage.tsx`
- Test: `console/web/src/features/settings/settings.test.tsx`

**Interfaces:**
- Consumes: `SettingsView`（Task 1 已加字段）、`getProductOverview`。
- Produces:
  - `SettingsView` 增加 `pluginRoot`、`productRoot`、`productDirs`、`rulesRoot`、`rulesOverlay`。
  - 设置页分区：工作区（产品根、`.atd` 根、四个产品目录、规则根/覆盖层）、git（分支、未提交文件数）、本地访问（监听地址、令牌状态）、诊断（产品根存在性/可读性）。

- [ ] **Step 1: 写失败测试**

`console/web/src/features/settings/settings.test.tsx`：

```tsx
const emptyOverview = {
  productRoot: '/product', pluginRoot: '/plugin', branch: 'main',
  lastCommit: null, gitAvailable: true, uncommittedCount: 0,
  counts: { requirements: 0, cases: 0, scripts: 0, designFiles: 0, keywordFiles: 0, resourceFiles: 0 },
  requirements: [], warnings: [],
};

it('shows product and plugin roots and the four product dirs', async () => {
  server.use(
    http.get('/api/settings', () =>
      HttpResponse.json({
        root: '/product/.atd',
        productRoot: '/product',
        pluginRoot: '/plugin',
        productDirs: { cases: 'cases', specs: 'specs', keywords: 'keywords', resources: 'resources' },
        rulesRoot: '/plugin/rules',
        rulesOverlay: '/product/rules',
        allowedRoots: [],
        nodeBin: '/usr/bin/node',
        host: '127.0.0.1',
        port: 5174,
        tokenSet: true,
      }),
    ),
    http.get('/api/product/overview', () => HttpResponse.json(emptyOverview)),
  );
  renderWithProviders(<SettingsPage />);
  expect(await screen.findByText('/product')).toBeInTheDocument();
  expect(screen.getByText('/plugin')).toBeInTheDocument();
  expect(screen.getByText('cases/')).toBeInTheDocument();
  expect(screen.getByText('specs/')).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix console/web test -- src/features/settings/settings.test.tsx`
Expected: FAIL，缺少字段/分区。

- [ ] **Step 3: 实现设置分区**

- `SettingsView` 增加服务端字段。
- `SettingsPage` 用 `useQuery(['product-overview'], getProductOverview)` 获取 branch、lastCommit、uncommittedCount；git 不可用时显示「不可用」。最近提交显示 `shortSha · subject · 时间`。
- 用 `Card` 分四块：工作区、git、本地访问、诊断；路径用 `font-mono break-all`，目录显示为 `cases/` 形式。
- 令牌只显示 Badge，不显示值。
- 诊断：`productRoot` 存在即「正常」；`git available` 为 false 时警告「git 不可用或产品根不是仓库」。不要新增后端诊断接口。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix console/web test -- src/features/settings/settings.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add console/web/src/api/types.ts console/web/src/features/settings
git commit -m "feat(console-web): show workspace roots and git state in settings"
```

---

## Task 14: 文档与全量验证

**Files:**
- Modify: `console/README.md`
- Modify: `.gitignore`
- Modify: `docs/superpowers/specs/2026-12-05-console-product-workspace-design.md`（仅在实现与 spec 有偏差时补一行「P0 实现说明」；否则不动）

- [ ] **Step 1: 更新 README 与 .gitignore**

检查 `.gitignore`：确认 `.atd/` 存在，追加 `lingce-report/`（spec §2.1）。

补充 README：
- `--root` 必须是 `<productRoot>/.atd`；`productRoot` 是启动时的工作仓库，`pluginRoot` 是插件资产根。
- 产品页读取 `cases/`、`specs/`、`keywords/`、`resources/`，默认只读；`--product-dirs` 可改目录名。
- 新增只读 API：`/api/product/overview`、`/api/product/requirements`、`/api/product/requirement`、`/api/product/cases`、`/api/product/case`、`/api/product/script`、`/api/product/file`。
- 内容区全宽；默认首页暂为运行列表，P1 切到工作台。
- P0 不包含入库 / promotion。

- [ ] **Step 2: 全量测试与构建**

Run:
```bash
npm --prefix console test
npm --prefix console/web test
npm --prefix console run typecheck
npm --prefix console/web run build
npm run typecheck
```

Expected: 全部 PASS。记录任何已有失败并确认与本计划无关。

- [ ] **Step 3: 冒烟验证（可选但推荐）**

Run:
```bash
node --import tsx console/src/main.ts --root /tmp/atd-product-smoke/.atd --token smoke --port 5199 --no-instance
```

另一终端：
```bash
curl -s -H 'x-atd-token: smoke' 'http://127.0.0.1:5199/api/product/overview'
curl -s -H 'x-atd-token: smoke' 'http://127.0.0.1:5199/api/product/requirement?path=%E4%BA%A4%E6%98%93%2F%E8%AE%A2%E5%8D%95%E9%80%80%E6%AC%BE'
```

Expected: overview 返回 `productRoot: "/tmp/atd-product-smoke"` 或空 requirements；无 token 返回 401。若 `/tmp/atd-product-smoke` 不存在，先按 Task 6 fixture 建一份最小产品仓库。

- [ ] **Step 4: 提交**

```bash
git add console/README.md docs/superpowers
git commit -m "docs(console): document product root and P0 product APIs"
```

---

## 已知 P0 简化（评审计划时确认）

这些是本计划有意不做的部分，不阻塞 P0 验收，但不能当成已完成：

- **工作台、运行列表信号、全局搜索、运行详情关联**：分别属于 P1 / P2；本计划只把默认首页暂时指向运行列表。
- **入库 / promotion**：spec 已明确暂缓；因此没有提交记录里的 `运行 → 需求` 关联，`draftCount` / `publishedCount` / `linkedRun` 一律为 `null`，UI 显示「未知 / 未关联」。
- **需求健康搜索**：P0 只按需求路径筛选；用例编号 / 标题 / 脚本文件名的搜索在产品页用例列表完成（那里有完整用例数据）。
- **产品树风险圆点**：P0 节点只显示数量；Case YAML v2 没有稳定的风险字段，风险汇总与 provenance / 质量关联留给 P4。
- **需求详情的用例 tab**：P0 复用产品页的列表 + 搜索；「树形 / 列表切换」与按状态 / 优先级筛选留到后续（产品页已经有需求 → 模块树）。
- **脚本 ↔ 用例映射**：P0 一律按同目录 `test_<case_code>.py` 命名推断并标注「按命名推断」；`code-manifest.json` 关联需要先有运行 ↔ 需求的提交记录，留到 P2/P4。
- **提交历史列**：P0 只显示 git commit 的 SHA / 时间 / 说明；运行、项目、操作者来自入库记录，P3 暂缓，P0 显示「未关联」或不展示这些列。
- **Markdown / pytest 高亮**：使用最小块级渲染与最小 Python tokenizer，不追求完整 CommonMark / Python 语法；不新增第三方渲染依赖。
- **设置页**：P0 只展示工作区路径、git 分支/最近提交/未提交数、本地访问与基本诊断；外观密度、默认首页、外部访问开关不在本计划。
- **用例执行结果**：P0 不从运行执行报告读取用例级执行状态，列表显示「未关联」；执行报告关联属于 P2/P4。

## 自检（写完后由作者执行）

- **Spec coverage**：P0 的配置拆分、仓库扫描层、产品页（需求树 / 需求详情 / Case YAML 与脚本渲染 / git 状态）分别由 Task 1–13 覆盖；P1/P2/P3 明确不在本计划。
- **Step scan**：每个 task 都有失败测试、实现、通过测试、提交；没有「TBD」「处理边界」这类空步骤。
- **Type consistency**：`ProductCaseSummary` / `ProductCaseDetail` / `ProductScriptSummary` / `RequirementSummary` / `ProductOverview` 在服务端与 `console/web/src/api/types.ts` 字段一致；路由查询参数名与 endpoints 一致。
- **Review Focus**：路径穿越（Task 2/7）、中文路径（Task 3/7/8）、空产品根/非 git（Task 5/6/7）、损坏 YAML（Task 3/7）、二进制/大文件（Task 4）都有 owning test。
- **Proportion**：本计划只描述决策、签名与测试，不转写组件实现细节。
