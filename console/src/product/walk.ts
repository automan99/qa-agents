import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { safeProductPath } from './paths.js';

export interface WalkedFile {
  path: string;
  size: number;
  modifiedAt: string;
}

export interface WalkOptions {
  extensions?: string[];
  includeHidden?: boolean;
}

function toPosix(value: string): string {
  return value.split('\\').join('/');
}

function matchesExtension(name: string, extensions: string[] | undefined): boolean {
  if (!extensions) {
    return true;
  }
  const lower = name.toLowerCase();
  return extensions.some((extension) => lower.endsWith(extension.toLowerCase()));
}

async function walk(
  root: string,
  directory: string,
  options: WalkOptions,
  entries: WalkedFile[],
): Promise<void> {
  let dirents: Dirent[];
  try {
    dirents = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  dirents.sort((left, right) => left.name.localeCompare(right.name));
  for (const dirent of dirents) {
    if (!options.includeHidden && dirent.name.startsWith('.')) {
      continue;
    }
    if (dirent.isSymbolicLink()) {
      continue;
    }
    const absolute = join(directory, dirent.name);
    if (dirent.isDirectory()) {
      await walk(root, absolute, options, entries);
      continue;
    }
    if (!dirent.isFile() || !matchesExtension(dirent.name, options.extensions)) {
      continue;
    }
    try {
      const info = await stat(absolute);
      entries.push({
        path: toPosix(relative(root, absolute)),
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      });
    } catch {
      continue;
    }
  }
}

export async function walkFiles(
  productRoot: string,
  relativeDir: string,
  options: WalkOptions = {},
): Promise<WalkedFile[]> {
  const directory = safeProductPath(productRoot, relativeDir);
  const info = await stat(directory).catch(() => null);
  if (!info || !info.isDirectory()) {
    return [];
  }
  const entries: WalkedFile[] = [];
  await walk(productRoot, directory, options, entries);
  entries.sort((left, right) => left.path.localeCompare(right.path));
  return entries;
}

export async function productPathExists(
  productRoot: string,
  relative: string,
): Promise<boolean> {
  try {
    await stat(safeProductPath(productRoot, relative));
    return true;
  } catch {
    return false;
  }
}
