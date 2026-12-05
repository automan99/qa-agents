import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ConsoleInstance {
  port: number;
  token: string;
  pid: number;
  started_at: string;
}

function instancePath(root: string): string {
  return join(root, 'console.json');
}

export async function writeInstanceFile(
  root: string,
  info: ConsoleInstance,
): Promise<void> {
  await mkdir(root, { recursive: true });
  const path = instancePath(root);
  await writeFile(path, `${JSON.stringify(info)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function readInstanceFile(
  root: string,
): Promise<ConsoleInstance | null> {
  try {
    const data: unknown = JSON.parse(
      await readFile(instancePath(root), 'utf8'),
    );
    if (!data || typeof data !== 'object') {
      return null;
    }
    const record = data as Record<string, unknown>;
    if (
      typeof record.port !== 'number' ||
      typeof record.token !== 'string' ||
      typeof record.pid !== 'number' ||
      typeof record.started_at !== 'string'
    ) {
      return null;
    }
    return {
      port: record.port,
      token: record.token,
      pid: record.pid,
      started_at: record.started_at,
    };
  } catch {
    return null;
  }
}

export async function removeInstanceFile(
  root: string,
  pid: number,
): Promise<void> {
  const info = await readInstanceFile(root);
  if (!info || info.pid !== pid) {
    return;
  }
  await rm(instancePath(root), { force: true });
}
