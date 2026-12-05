/** 读取锁定的版本矩阵。 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from './common.js';

export function loadVersions(root?: string): Record<string, string> {
  let path = root ? root : repoRoot();
  if (isDirectory(path)) {
    path = join(path, 'versions.lock');
  }
  if (!existsSync(path)) {
    return {};
  }
  const versions: Record<string, string> = {};
  for (let line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    const separatorIndex = line.indexOf('=');
    if (separatorIndex === -1) continue;
    const key = line.slice(0, separatorIndex);
    const value = line.slice(separatorIndex + 1);
    versions[strip(key)] = stripQuotes(strip(value));
  }
  return versions;
}

function strip(value: string): string {
  return value.trim();
}

function stripQuotes(value: string): string {
  return value
    .replace(/^"+/, '')
    .replace(/"+$/, '')
    .replace(/^'+/, '')
    .replace(/'+$/, '');
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
