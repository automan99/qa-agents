import { open, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { resolveProductFile } from './paths.js';
import type {
  ProductFileEntry,
  ProductFileKind,
  ProductFileView,
} from './types.js';
import { walkFiles } from './walk.js';

export const TEXT_PREVIEW_LIMIT = 512 * 1024;

export interface Preview {
  text: string | null;
  binary: boolean;
  truncated: boolean;
}

export async function assertRegularFile(absolute: string): Promise<Stats> {
  const info = await stat(absolute);
  if (!info.isFile()) {
    throw new HttpError(400, 'invalid_path', 'path is not a file');
  }
  return info;
}

export async function readPreview(
  absolute: string,
  size: number,
): Promise<Preview> {
  const handle = await open(absolute, 'r');
  try {
    const length = Math.min(size, TEXT_PREVIEW_LIMIT + 1);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    const truncated = size > TEXT_PREVIEW_LIMIT;
    const slice = buffer.subarray(0, Math.min(bytesRead, TEXT_PREVIEW_LIMIT));
    const binary = slice.subarray(0, Math.min(slice.length, 8192)).includes(0);
    return {
      text: binary ? null : slice.toString('utf8'),
      binary,
      truncated,
    };
  } finally {
    await handle.close();
  }
}

function toEntry(file: {
  path: string;
  size: number;
  modifiedAt: string;
}): ProductFileEntry {
  return { path: file.path, size: file.size, modifiedAt: file.modifiedAt };
}

export async function listDesignFiles(
  config: ConsoleConfig,
  requirement: string,
): Promise<ProductFileEntry[]> {
  const files = await walkFiles(
    config.productRoot,
    `${config.productDirs.specs}/${requirement}`,
  );
  return files.map(toEntry);
}

export async function listKeywordFiles(
  config: ConsoleConfig,
): Promise<ProductFileEntry[]> {
  const files = await walkFiles(config.productRoot, config.productDirs.keywords);
  return files.map(toEntry);
}

export async function listResourceFiles(
  config: ConsoleConfig,
): Promise<ProductFileEntry[]> {
  const files = await walkFiles(
    config.productRoot,
    config.productDirs.resources,
  );
  return files.map(toEntry);
}

const KIND_CONFIG: Record<
  ProductFileKind,
  'specs' | 'keywords' | 'resources'
> = {
  design: 'specs',
  keyword: 'keywords',
  resource: 'resources',
};

export async function readProductFile(
  config: ConsoleConfig,
  kind: ProductFileKind,
  path: string,
): Promise<ProductFileView> {
  const directory = config.productDirs[KIND_CONFIG[kind]];
  if (path !== directory && !path.startsWith(`${directory}/`)) {
    throw new HttpError(400, 'invalid_path', 'file is outside its product dir');
  }
  const absolute = await resolveProductFile(config.productRoot, path);
  const info = await assertRegularFile(absolute);
  const preview = await readPreview(absolute, info.size);
  return {
    path,
    size: info.size,
    modifiedAt: info.mtime.toISOString(),
    kind,
    ...preview,
  };
}
