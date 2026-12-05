import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ConsoleConfig {
  repoRoot: string;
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

export function loadConfig(overrides: Partial<ConsoleConfig> = {}): ConsoleConfig {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const defaultRepoRoot = hasAtdCli(join(moduleDir, '..'))
    ? resolve(moduleDir, '..')
    : resolve(moduleDir, '..', '..');
  const repoRoot = overrides.repoRoot ?? defaultRepoRoot;
  const root = overrides.root ?? join(repoRoot, '.atd');
  return {
    repoRoot,
    root,
    host: overrides.host ?? '127.0.0.1',
    port: overrides.port ?? 5174,
    nodeBin: overrides.nodeBin ?? process.execPath,
    webRoot: overrides.webRoot ?? join(repoRoot, 'console', 'web', 'dist'),
    rulesRoot: overrides.rulesRoot ?? join(repoRoot, 'rules'),
    rulesOverlay: overrides.rulesOverlay ?? join(dirname(root), 'rules'),
    token:
      overrides.token ??
      process.env.ATD_CONSOLE_TOKEN ??
      randomBytes(16).toString('hex'),
  };
}
