import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ConsoleConfig {
  repoRoot: string;
  root: string;
  host: string;
  port: number;
  token: string;
  pythonBin: string;
  webRoot: string;
}

export function loadConfig(overrides: Partial<ConsoleConfig> = {}): ConsoleConfig {
  const defaultRepoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const repoRoot = overrides.repoRoot ?? defaultRepoRoot;
  return {
    repoRoot,
    root: overrides.root ?? join(repoRoot, '.atd'),
    host: overrides.host ?? '127.0.0.1',
    port: overrides.port ?? 5174,
    pythonBin: overrides.pythonBin ?? 'python3',
    webRoot: overrides.webRoot ?? join(repoRoot, 'console', 'web', 'dist'),
    token:
      overrides.token ??
      process.env.ATD_CONSOLE_TOKEN ??
      randomBytes(16).toString('hex'),
  };
}
