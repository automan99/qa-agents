/** 豁免审批链接的生成、重置与（后续任务）签署编排。 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';
import type { KeyedLock } from './keyedLock.js';
import { extractWaiverRequests } from './runWaivers.js';
import type { WaiverToolInvoker } from './toolPlane.js';
import { appendWaiverAudit } from './waiverAudit.js';
import type { WaiverApprovalStore } from './waiverApprovals.js';
import type { WaiverLinkStore } from './waiverLinks.js';

export interface WaiverServiceActor {
  id: string;
  name: string;
}

export interface WaiverServiceOptions {
  config: ConsoleConfig;
  links: WaiverLinkStore;
  approvals: WaiverApprovalStore;
  lock: KeyedLock;
  invoke: WaiverToolInvoker;
  onSigned?: (runDir: string) => void | Promise<void>;
}

export interface GeneratedWaiverLink {
  link_id: string;
  url: string;
  expires_at: string;
}

function lockKey(runDir: string, waiverId: string): string {
  return `${runDir}\0${waiverId}`;
}

async function readJson(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

export class WaiverService {
  private readonly config: ConsoleConfig;
  private readonly links: WaiverLinkStore;
  private readonly approvals: WaiverApprovalStore;
  private readonly lock: KeyedLock;
  private readonly invoke: WaiverToolInvoker;
  private readonly onSigned?: (runDir: string) => void | Promise<void>;

  constructor(options: WaiverServiceOptions) {
    this.config = options.config;
    this.links = options.links;
    this.approvals = options.approvals;
    this.lock = options.lock;
    this.invoke = options.invoke;
    this.onSigned = options.onSigned;
  }

  private async readRequest(
    runDir: string,
    waiverId: string,
  ): Promise<{ request: Record<string, unknown>; required: number }> {
    const data = await readJson(join(runDir, 'waiver-requests.json'));
    const requests = data === null ? [] : extractWaiverRequests(data);
    const request = requests.find(
      (row) =>
        String(row.waiver_id ?? '') === waiverId ||
        String(row.obligation_id ?? '') === waiverId,
    );
    if (!request) {
      throw new HttpError(404, 'waiver_not_found', '豁免请求不存在');
    }
    const risk = String(request.risk_level ?? '').toUpperCase();
    return { request, required: risk === 'CRITICAL' ? 2 : 1 };
  }

  private async isSigned(
    runDir: string,
    waiverId: string,
  ): Promise<boolean> {
    const data = await readJson(
      join(runDir, 'artifacts', 'coverage-waiver.json'),
    );
    if (typeof data !== 'object' || data === null) {
      return false;
    }
    const waivers = (data as Record<string, unknown>).waivers;
    if (!Array.isArray(waivers)) {
      return false;
    }
    return waivers.some(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        String((row as Record<string, unknown>).waiver_id ?? '') ===
          waiverId,
    );
  }

  async generateLinks(
    runDir: string,
    projectId: string,
    runId: string,
    waiverId: string,
    actor: WaiverServiceActor,
  ): Promise<{ links: GeneratedWaiverLink[] }> {
    return this.lock.run(lockKey(runDir, waiverId), async () => {
      const { request, required } = await this.readRequest(
        runDir,
        waiverId,
      );
      if (await this.isSigned(runDir, waiverId)) {
        throw new HttpError(
          409,
          'waiver_signed',
          'waiver_signed: 该豁免已签署',
        );
      }
      const approval = await this.approvals.get(
        runDir,
        waiverId,
        required,
      );
      const remaining = required - approval.approvals.length;
      if (remaining <= 0) {
        throw new HttpError(
          409,
          'approval_complete',
          'approval_complete: 该豁免审批人数已满足',
        );
      }
      const publicUrl = this.config.publicUrl;
      if (!publicUrl) {
        throw new HttpError(
          500,
          'oauth_not_configured',
          '未配置 ATD_CONSOLE_PUBLIC_URL',
        );
      }
      const now = Date.now();
      let expiresMs = now + this.config.waiverLinkTtlHours * 3_600_000;
      const requestedExpiry = Date.parse(
        String(request.expires_at ?? ''),
      );
      if (Number.isFinite(requestedExpiry)) {
        expiresMs = Math.min(expiresMs, requestedExpiry);
      }
      if (expiresMs <= now) {
        throw new HttpError(409, 'waiver_expired', '该豁免已过期');
      }
      await this.links.revokeForWaiver(runDir, waiverId);
      const created = await this.links.createLinks(
        {
          waiverId,
          projectId,
          runId,
          runDir,
          createdBy: actor,
          expiresAt: new Date(expiresMs).toISOString(),
        },
        remaining,
      );
      for (const item of created) {
        appendWaiverAudit(runDir, {
          action: 'link_created',
          waiver_id: waiverId,
          link_id: item.record.link_id,
          actor,
          result: 'ok',
        });
      }
      return {
        links: created.map((item) => ({
          link_id: item.record.link_id,
          url: `${publicUrl}/waiver/${item.token}`,
          expires_at: item.record.expires_at,
        })),
      };
    });
  }

  async resetApprovals(
    runDir: string,
    waiverId: string,
    actor: WaiverServiceActor,
  ): Promise<void> {
    await this.lock.run(lockKey(runDir, waiverId), async () => {
      const { required } = await this.readRequest(runDir, waiverId);
      await this.approvals.reset(runDir, waiverId, required);
      await this.links.revokeForWaiver(runDir, waiverId);
      appendWaiverAudit(runDir, {
        action: 'approvals_reset',
        waiver_id: waiverId,
        actor,
        result: 'ok',
      });
    });
  }
}
