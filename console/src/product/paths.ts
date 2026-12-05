import { realpath } from 'node:fs/promises';
import { sep } from 'node:path';
import { HttpError } from '../errors.js';
import { safeJoin } from '../paths.js';

export function normalizeProductRelative(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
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
      const code = 'product_root_not_found';
      const message = `file not found: ${relative}`;
      if (!(await pathExists(productRoot))) {
        throw new HttpError(404, code, `product root not found: ${productRoot}`);
      }
      throw new HttpError(404, 'not_found', message);
    }
    throw error;
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    throw new HttpError(400, 'invalid_path', 'path escapes product root');
  }
  return target;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await realpath(path);
    return true;
  } catch {
    return false;
  }
}
