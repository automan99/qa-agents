import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

export type AuthMode = 'token' | 'oauth';

export interface TpOAuthConfig {
  authorizeUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  userIdField: string;
  userNameField: string;
}

export interface AuthConfigResolution {
  mode: AuthMode;
  oauth: TpOAuthConfig | null;
  publicUrl: string | null;
  trustProxy: boolean;
}

export interface ConsoleConfig {
  pluginRoot: string;
  productRoot: string;
  productDirs: ProductDirs;
  root: string;
  host: string;
  port: number;
  token: string;
  nodeBin: string;
  webRoot: string;
  rulesRoot: string;
  rulesOverlay: string;
  authMode: AuthMode;
  oauth: TpOAuthConfig | null;
  publicUrl: string | null;
  trustProxy: boolean;
  stateDir: string;
  waiverPrivateKeyFile: string | null;
  waiverPublicKeyFile: string | null;
  waiverKeyId: string;
  waiverLinkTtlHours: number;
}

const OAUTH_ENV_KEYS = [
  'ATD_TP_OAUTH_AUTHORIZE_URL',
  'ATD_TP_OAUTH_TOKEN_URL',
  'ATD_TP_OAUTH_USERINFO_URL',
  'ATD_TP_OAUTH_CLIENT_ID',
  'ATD_TP_OAUTH_CLIENT_SECRET',
  'ATD_CONSOLE_PUBLIC_URL',
] as const;

function absoluteHttpUrl(name: string, raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} 必须是绝对 URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} 必须是 http:// 或 https:// URL`);
  }
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/** 解析 TP OAuth 配置；未配置时返回 token 模式，部分配置直接失败。 */
export function resolveAuthConfig(
  env: NodeJS.ProcessEnv,
): AuthConfigResolution {
  const values = new Map<string, string>();
  for (const key of OAUTH_ENV_KEYS) {
    const value = (env[key] ?? '').trim();
    if (value !== '') {
      values.set(key, value);
    }
  }
  const trustProxy = env.ATD_CONSOLE_TRUST_PROXY === '1';
  if (values.size === 0) {
    return { mode: 'token', oauth: null, publicUrl: null, trustProxy };
  }
  const missing = OAUTH_ENV_KEYS.filter((key) => !values.has(key));
  if (missing.length > 0) {
    throw new Error(`OAuth 配置不完整：缺少 ${missing.join(', ')}`);
  }
  const publicUrl = absoluteHttpUrl(
    'ATD_CONSOLE_PUBLIC_URL',
    values.get('ATD_CONSOLE_PUBLIC_URL') as string,
  );
  return {
    mode: 'oauth',
    publicUrl,
    trustProxy,
    oauth: {
      authorizeUrl: values.get('ATD_TP_OAUTH_AUTHORIZE_URL') as string,
      tokenUrl: values.get('ATD_TP_OAUTH_TOKEN_URL') as string,
      userInfoUrl: values.get('ATD_TP_OAUTH_USERINFO_URL') as string,
      clientId: values.get('ATD_TP_OAUTH_CLIENT_ID') as string,
      clientSecret: values.get('ATD_TP_OAUTH_CLIENT_SECRET') as string,
      scope: (env.ATD_TP_OAUTH_SCOPE ?? '').trim() || 'openid profile',
      userIdField: (env.ATD_TP_OAUTH_USER_ID_FIELD ?? '').trim() || 'sub',
      userNameField: (env.ATD_TP_OAUTH_USER_NAME_FIELD ?? '').trim() || 'name',
    },
  };
}

function hasAtdCli(root: string): boolean {
  return [
    join(root, 'tools', 'atd', 'cli.js'),
    join(root, 'tools', 'atd', 'dist', 'cli.js'),
    join(root, 'tools', 'atd', 'cli.ts'),
  ].some((candidate) => existsSync(candidate));
}

export function loadConfig(
  overrides: Partial<Omit<ConsoleConfig, 'productDirs'>> & {
    productDirs?: Partial<ProductDirs>;
  } = {},
): ConsoleConfig {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const defaultRepoRoot = hasAtdCli(join(moduleDir, '..'))
    ? resolve(moduleDir, '..')
    : resolve(moduleDir, '..', '..');
  const pluginRoot = overrides.pluginRoot ?? defaultRepoRoot;
  const root =
    overrides.root ?? join(overrides.productRoot ?? pluginRoot, '.atd');
  const productRoot = overrides.productRoot ?? dirname(resolve(root));
  const resolvedAuth = resolveAuthConfig(process.env);
  const ttlRaw =
    overrides.waiverLinkTtlHours ??
    Number(process.env.ATD_WAIVER_LINK_TTL_HOURS ?? 48);
  if (!Number.isFinite(ttlRaw) || ttlRaw <= 0) {
    throw new Error('ATD_WAIVER_LINK_TTL_HOURS 必须是正数');
  }
  return {
    pluginRoot,
    productRoot,
    productDirs: { ...DEFAULT_PRODUCT_DIRS, ...overrides.productDirs },
    root,
    host:
      overrides.host ?? process.env.ATD_CONSOLE_HOST ?? '127.0.0.1',
    port: overrides.port ?? 5174,
    nodeBin: overrides.nodeBin ?? process.execPath,
    webRoot: overrides.webRoot ?? join(pluginRoot, 'console', 'web', 'dist'),
    rulesRoot: overrides.rulesRoot ?? join(pluginRoot, 'rules'),
    rulesOverlay: overrides.rulesOverlay ?? join(productRoot, 'rules'),
    authMode: overrides.authMode ?? resolvedAuth.mode,
    oauth:
      overrides.oauth !== undefined ? overrides.oauth : resolvedAuth.oauth,
    publicUrl:
      overrides.publicUrl !== undefined
        ? overrides.publicUrl
        : resolvedAuth.publicUrl,
    trustProxy: overrides.trustProxy ?? resolvedAuth.trustProxy,
    stateDir:
      overrides.stateDir ??
      process.env.ATD_CONSOLE_STATE_DIR ??
      join(homedir(), '.atd-console'),
    waiverPrivateKeyFile:
      overrides.waiverPrivateKeyFile ??
      process.env.ATD_WAIVER_PRIVATE_KEY_FILE ??
      null,
    waiverPublicKeyFile:
      overrides.waiverPublicKeyFile ??
      process.env.ATD_WAIVER_PUBLIC_KEY_FILE ??
      null,
    waiverKeyId:
      overrides.waiverKeyId ?? process.env.ATD_WAIVER_KEY_ID ?? 'default',
    waiverLinkTtlHours: ttlRaw,
    token:
      overrides.token ??
      process.env.ATD_CONSOLE_TOKEN ??
      randomBytes(16).toString('hex'),
  };
}
