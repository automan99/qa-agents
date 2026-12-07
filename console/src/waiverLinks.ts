/** 一次性豁免审批链接：只存 token 哈希，链接记录落控制台状态目录。 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { HttpError } from './errors.js';
import type { SessionUser } from './sessions.js';

export interface WaiverLinkActor {
  id: string;
  name: string;
}

export interface WaiverLinkRecord {
  link_id: string;
  waiver_id: string;
  project_id: string;
  run_id: string;
  run_dir: string;
  created_at: string;
  created_by: WaiverLinkActor;
  expires_at: string;
  status: 'active' | 'used' | 'revoked' | 'expired';
  used_at: string | null;
  used_by: WaiverLinkActor | null;
  revoked_at: string | null;
}

export interface CreateWaiverLinkInput {
  waiverId: string;
  projectId: string;
  runId: string;
  runDir: string;
  createdBy: WaiverLinkActor;
  expiresAt: string;
}

export interface WaiverLinkStoreOptions {
  now?: () => number;
}

function linkId(token: string): string {
  return `sha256:${createHash('sha256').update(token, 'utf8').digest('hex')}`;
}

function fileName(linkIdValue: string): string {
  return `${linkIdValue.slice('sha256:'.length)}.json`;
}

function linksDir(stateDir: string): string {
  return join(stateDir, 'waiver-links');
}

function isActor(value: unknown): value is WaiverLinkActor {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).id === 'string' &&
    typeof (value as Record<string, unknown>).name === 'string'
  );
}

function parseRecord(value: unknown): WaiverLinkRecord | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (
    typeof record.link_id !== 'string' ||
    typeof record.waiver_id !== 'string' ||
    typeof record.project_id !== 'string' ||
    typeof record.run_id !== 'string' ||
    typeof record.run_dir !== 'string' ||
    typeof record.created_at !== 'string' ||
    typeof record.expires_at !== 'string' ||
    !['active', 'used', 'revoked', 'expired'].includes(String(status)) ||
    !isActor(record.created_by)
  ) {
    return null;
  }
  return {
    link_id: record.link_id,
    waiver_id: record.waiver_id,
    project_id: record.project_id,
    run_id: record.run_id,
    run_dir: record.run_dir,
    created_at: record.created_at,
    created_by: record.created_by,
    expires_at: record.expires_at,
    status: status as WaiverLinkRecord['status'],
    used_at: typeof record.used_at === 'string' ? record.used_at : null,
    used_by: isActor(record.used_by) ? record.used_by : null,
    revoked_at:
      typeof record.revoked_at === 'string' ? record.revoked_at : null,
  };
}

async function writeAtomic(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temp, path);
}

export class WaiverLinkStore {
  private readonly stateDir: string;
  private readonly now: () => number;

  constructor(stateDir: string, options: WaiverLinkStoreOptions = {}) {
    this.stateDir = stateDir;
    this.now = options.now ?? Date.now;
  }

  async createLinks(
    input: CreateWaiverLinkInput,
    count: number,
  ): Promise<Array<{ token: string; record: WaiverLinkRecord }>> {
    const dir = linksDir(this.stateDir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await this.revokeForWaiver(input.runDir, input.waiverId);
    const created: Array<{ token: string; record: WaiverLinkRecord }> = [];
    for (let index = 0; index < count; index += 1) {
      const token = randomBytes(32).toString('base64url');
      const record: WaiverLinkRecord = {
        link_id: linkId(token),
        waiver_id: input.waiverId,
        project_id: input.projectId,
        run_id: input.runId,
        run_dir: input.runDir,
        created_at: new Date(this.now()).toISOString(),
        created_by: input.createdBy,
        expires_at: input.expiresAt,
        status: 'active',
        used_at: null,
        used_by: null,
        revoked_at: null,
      };
      await writeAtomic(join(dir, fileName(record.link_id)), record);
      created.push({ token, record });
    }
    return created;
  }

  async findByToken(token: string): Promise<WaiverLinkRecord | null> {
    if (!token) {
      return null;
    }
    const id = linkId(token);
    let text: string;
    try {
      text = await readFile(join(linksDir(this.stateDir), fileName(id)), 'utf8');
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    const record = parseRecord(parsed);
    if (!record || record.link_id !== id) {
      return null;
    }
    if (record.status === 'active') {
      const expires = Date.parse(record.expires_at);
      if (Number.isFinite(expires) && expires <= this.now()) {
        return { ...record, status: 'expired' };
      }
    }
    return record;
  }

  async useLink(
    token: string,
    user: SessionUser,
  ): Promise<WaiverLinkRecord> {
    const record = await this.findByToken(token);
    if (!record) {
      throw new HttpError(404, 'invalid_link', 'invalid_link: 审批链接不存在');
    }
    if (record.status !== 'active') {
      const code =
        record.status === 'used'
          ? 'link_used'
          : record.status === 'expired'
            ? 'link_expired'
            : 'link_revoked';
      const detail =
        code === 'link_used'
          ? '审批链接已使用'
          : code === 'link_expired'
            ? '审批链接已过期'
            : '审批链接已撤销';
      throw new HttpError(410, code, `${code}: ${detail}`);
    }
    const updated: WaiverLinkRecord = {
      ...record,
      status: 'used',
      used_at: new Date(this.now()).toISOString(),
      used_by: { id: user.id, name: user.name },
    };
    await writeAtomic(
      join(linksDir(this.stateDir), fileName(updated.link_id)),
      updated,
    );
    return updated;
  }

  async listForWaiver(
    runDir: string,
    waiverId: string,
  ): Promise<WaiverLinkRecord[]> {
    let names: string[];
    try {
      names = await readdir(linksDir(this.stateDir));
    } catch {
      return [];
    }
    const records: WaiverLinkRecord[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) {
        continue;
      }
      let text: string;
      try {
        text = await readFile(join(linksDir(this.stateDir), name), 'utf8');
      } catch {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        continue;
      }
      const record = parseRecord(parsed);
      if (
        !record ||
        record.run_dir !== runDir ||
        record.waiver_id !== waiverId
      ) {
        continue;
      }
      if (record.status === 'active') {
        const expires = Date.parse(record.expires_at);
        if (Number.isFinite(expires) && expires <= this.now()) {
          records.push({ ...record, status: 'expired' });
          continue;
        }
      }
      records.push(record);
    }
    records.sort((left, right) =>
      left.created_at < right.created_at ? -1 : 1,
    );
    return records;
  }

  async revokeForWaiver(runDir: string, waiverId: string): Promise<void> {
    const records = await this.listForWaiver(runDir, waiverId);
    const now = new Date(this.now()).toISOString();
    for (const record of records) {
      if (record.status !== 'active') {
        continue;
      }
      const updated: WaiverLinkRecord = {
        ...record,
        status: 'revoked',
        revoked_at: now,
      };
      await writeAtomic(
        join(linksDir(this.stateDir), fileName(updated.link_id)),
        updated,
      );
    }
  }
}
