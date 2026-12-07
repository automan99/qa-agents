import type { FastifyInstance } from 'fastify';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { assertJsonWrite } from '../origin.js';
import type { WorkspaceManager } from '../workspaces.js';

const MAX_DIR_ENTRIES = 1000;

function bodyPath(body: unknown): string {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'invalid_request', 'body 必须是 JSON 对象');
  }
  const value = (body as Record<string, unknown>).path;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, 'invalid_request', 'path 不能为空');
  }
  return value;
}

function bodyId(body: unknown): string {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'invalid_request', 'body 必须是 JSON 对象');
  }
  const value = (body as Record<string, unknown>).id;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, 'invalid_request', 'id 不能为空');
  }
  return value;
}

export async function workspaceRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
  manager: WorkspaceManager,
): Promise<void> {
  app.get('/api/workspaces', async () => manager.list());

  app.post('/api/workspaces', async (request) => {
    assertJsonWrite(request, config);
    return manager.add(bodyPath(request.body));
  });

  app.put('/api/workspaces/active', async (request) => {
    assertJsonWrite(request, config);
    return manager.activate(bodyId(request.body));
  });

  app.get('/api/fs/dirs', async (request) => {
    const query = request.query as Record<string, unknown>;
    const raw =
      typeof query.path === 'string' ? query.path.trim() : '';
    const target = raw === '' ? homedir() : raw;
    if (!isAbsolute(target)) {
      throw new HttpError(400, 'invalid_path', '目录路径必须是绝对路径');
    }
    let real: string;
    try {
      real = await realpath(target);
    } catch {
      throw new HttpError(404, 'not_found', '目录不存在');
    }
    const info = await stat(real);
    if (!info.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', '路径必须是目录');
    }
    const dirents = await readdir(real, { withFileTypes: true });
    const entries = (
      await Promise.all(
        dirents.map(async (entry) => {
          const full = join(real, entry.name);
          if (entry.isDirectory()) {
            return { name: entry.name, path: full };
          }
          if (entry.isSymbolicLink()) {
            try {
              const target = await stat(full);
              if (target.isDirectory()) {
                return { name: entry.name, path: full };
              }
            } catch {
              return null;
            }
          }
          return null;
        }),
      )
    )
      .filter((entry): entry is { name: string; path: string } => entry !== null)
      .sort((left, right) => left.name.localeCompare(right.name));
    const parent = dirname(real);
    return {
      path: real,
      parent: parent === real ? null : parent,
      entries: entries.slice(0, MAX_DIR_ENTRIES),
      truncated: entries.length > MAX_DIR_ENTRIES,
    };
  });
}
