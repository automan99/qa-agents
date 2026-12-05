import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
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
  return {
    pluginRoot,
    productRoot,
    productDirs: { ...DEFAULT_PRODUCT_DIRS, ...overrides.productDirs },
    root,
    host: overrides.host ?? '127.0.0.1',
    port: overrides.port ?? 5174,
    nodeBin: overrides.nodeBin ?? process.execPath,
    webRoot: overrides.webRoot ?? join(pluginRoot, 'console', 'web', 'dist'),
    rulesRoot: overrides.rulesRoot ?? join(pluginRoot, 'rules'),
    rulesOverlay: overrides.rulesOverlay ?? join(productRoot, 'rules'),
    token:
      overrides.token ??
      process.env.ATD_CONSOLE_TOKEN ??
      randomBytes(16).toString('hex'),
  };
}
