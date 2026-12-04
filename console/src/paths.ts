import { resolve, sep } from 'node:path';
import { HttpError } from './errors.js';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function assertId(value: string, label: string): string {
  if (!ID_RE.test(value)) {
    throw new HttpError(400, 'invalid_path', `invalid ${label}`);
  }
  return value;
}

export function safeJoin(root: string, ...segments: string[]): string {
  const resolvedRoot = resolve(root);
  const target = resolve(resolvedRoot, ...segments);
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + sep)) {
    throw new HttpError(400, 'invalid_path', 'path escapes root');
  }
  return target;
}
