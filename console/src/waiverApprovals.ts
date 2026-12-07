/** 按 waiver 聚合的审批状态：approvals 是唯一计数源，链接只是令牌。 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';

import { HttpError } from './errors.js';

export interface WaiverApproval {
  tp_user_id: string;
  tp_user_name: string;
  at: string;
  link_id: string;
}

export interface WaiverApprovalRecord {
  waiver_id: string;
  run_dir: string;
  required_approvers: number;
  status: 'none' | 'partial' | 'signed' | 'error';
  approvals: WaiverApproval[];
  last_error: string | null;
  updated_at: string;
}

export interface WaiverApprovalStoreOptions {
  now?: () => number;
}

function approvalsDir(stateDir: string): string {
  return join(stateDir, 'waiver-approvals');
}

async function approvalKey(runDir: string, waiverId: string): Promise<string> {
  let real = runDir;
  try {
    real = await realpath(runDir);
  } catch {
    real = resolve(runDir);
  }
  return createHash('sha256')
    .update(`${real}\0${waiverId}`, 'utf8')
    .digest('hex');
}

function parseRecord(value: unknown): WaiverApprovalRecord | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.waiver_id !== 'string' ||
    typeof record.run_dir !== 'string' ||
    typeof record.required_approvers !== 'number' ||
    !['none', 'partial', 'signed', 'error'].includes(String(record.status)) ||
    !Array.isArray(record.approvals) ||
    typeof record.updated_at !== 'string'
  ) {
    return null;
  }
  const approvals: WaiverApproval[] = [];
  for (const item of record.approvals) {
    if (
      typeof item === 'object' &&
      item !== null &&
      typeof (item as Record<string, unknown>).tp_user_id === 'string' &&
      typeof (item as Record<string, unknown>).tp_user_name === 'string' &&
      typeof (item as Record<string, unknown>).at === 'string' &&
      typeof (item as Record<string, unknown>).link_id === 'string'
    ) {
      approvals.push(item as unknown as WaiverApproval);
    }
  }
  return {
    waiver_id: record.waiver_id,
    run_dir: record.run_dir,
    required_approvers: record.required_approvers,
    status: record.status as WaiverApprovalRecord['status'],
    approvals,
    last_error:
      typeof record.last_error === 'string' ? record.last_error : null,
    updated_at: record.updated_at,
  };
}

async function writeAtomic(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temp, path);
}

export class WaiverApprovalStore {
  private readonly stateDir: string;
  private readonly now: () => number;

  constructor(stateDir: string, options: WaiverApprovalStoreOptions = {}) {
    this.stateDir = stateDir;
    this.now = options.now ?? Date.now;
  }

  private async path(
    runDir: string,
    waiverId: string,
  ): Promise<string> {
    return join(
      approvalsDir(this.stateDir),
      `${await approvalKey(runDir, waiverId)}.json`,
    );
  }

  async get(
    runDir: string,
    waiverId: string,
    requiredApprovers: number,
  ): Promise<WaiverApprovalRecord> {
    const path = await this.path(runDir, waiverId);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch {
      return {
        waiver_id: waiverId,
        run_dir: runDir,
        required_approvers: requiredApprovers,
        status: 'none',
        approvals: [],
        last_error: null,
        updated_at: new Date(this.now()).toISOString(),
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return (
      parseRecord(parsed) ?? {
        waiver_id: waiverId,
        run_dir: runDir,
        required_approvers: requiredApprovers,
        status: 'none',
        approvals: [],
        last_error: null,
        updated_at: new Date(this.now()).toISOString(),
      }
    );
  }

  async addApproval(
    runDir: string,
    waiverId: string,
    requiredApprovers: number,
    approval: WaiverApproval,
  ): Promise<WaiverApprovalRecord> {
    const base = await this.get(runDir, waiverId, requiredApprovers);
    if (base.status === 'signed') {
      throw new HttpError(
        409,
        'waiver_signed',
        'waiver_signed: 该豁免已签署',
      );
    }
    if (
      base.approvals.some(
        (item) => item.tp_user_id === approval.tp_user_id,
      )
    ) {
      throw new HttpError(
        409,
        'duplicate_approver',
        'duplicate_approver: 同一用户不能重复审批同一条豁免',
      );
    }
    const updated: WaiverApprovalRecord = {
      ...base,
      required_approvers: requiredApprovers,
      status: 'partial',
      approvals: [...base.approvals, approval],
      last_error: null,
      updated_at: new Date(this.now()).toISOString(),
    };
    await this.write(runDir, waiverId, updated);
    return updated;
  }

  async markSigned(
    runDir: string,
    waiverId: string,
    requiredApprovers: number,
  ): Promise<void> {
    const record = await this.get(runDir, waiverId, requiredApprovers);
    await this.write(runDir, waiverId, {
      ...record,
      status: 'signed',
      last_error: null,
      updated_at: new Date(this.now()).toISOString(),
    });
  }

  async markError(
    runDir: string,
    waiverId: string,
    requiredApprovers: number,
    message: string,
  ): Promise<void> {
    const record = await this.get(runDir, waiverId, requiredApprovers);
    await this.write(runDir, waiverId, {
      ...record,
      status: 'error',
      last_error: message,
      updated_at: new Date(this.now()).toISOString(),
    });
  }

  async reset(
    runDir: string,
    waiverId: string,
    requiredApprovers: number,
  ): Promise<void> {
    const record = await this.get(runDir, waiverId, requiredApprovers);
    await this.write(runDir, waiverId, {
      ...record,
      required_approvers: requiredApprovers,
      status: 'none',
      approvals: [],
      last_error: null,
      updated_at: new Date(this.now()).toISOString(),
    });
  }

  private async write(
    runDir: string,
    waiverId: string,
    record: WaiverApprovalRecord,
  ): Promise<void> {
    await mkdir(approvalsDir(this.stateDir), {
      recursive: true,
      mode: 0o700,
    });
    await writeAtomic(
      await this.path(runDir, waiverId),
      record,
    );
  }
}
