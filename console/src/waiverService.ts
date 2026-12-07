/** 豁免审批链接的生成、重置与（后续任务）签署编排。 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';
import type { KeyedLock } from './keyedLock.js';
import { extractWaiverRequests } from './runWaivers.js';
import type {
  CoverageCheckResult,
  GateCheckResult,
  WaiverToolInvoker,
} from './toolPlane.js';
import type { SessionUser } from './sessions.js';
import { appendWaiverAudit } from './waiverAudit.js';
import type {
  WaiverApprovalRecord,
  WaiverApprovalStore,
} from './waiverApprovals.js';
import type {
  WaiverLinkRecord,
  WaiverLinkStore,
} from './waiverLinks.js';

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

export interface ApproveLinkMeta {
  ip: string;
  userAgent: string;
}

export type ApproveLinkResult =
  | {
      status: 'pending_approval';
      approvals: Array<{ id: string; name: string; at: string }>;
      required_approvers: number;
    }
  | {
      status: 'signed';
      waiver_id: string;
      coverage: CoverageCheckResult;
      gate: GateCheckResult;
    }
  | {
      status: 'signed_gate_failed';
      waiver_id: string;
      coverage: CoverageCheckResult;
      gate: GateCheckResult;
    }
  | {
      status: 'signed_coverage_failed';
      waiver_id: string;
      coverage_error: string;
    }
  | { status: 'sign_failed'; error: string };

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

  private assertActiveLink(
    link: WaiverLinkRecord | null,
  ): WaiverLinkRecord {
    if (!link) {
      throw new HttpError(404, 'invalid_link', 'invalid_link: 审批链接不存在');
    }
    if (link.status !== 'active') {
      const code =
        link.status === 'used'
          ? 'link_used'
          : link.status === 'expired'
            ? 'link_expired'
            : 'link_revoked';
      throw new HttpError(410, code, `${code}: 审批链接已失效`);
    }
    return link;
  }

  async getApproval(
    runDir: string,
    waiverId: string,
  ): Promise<WaiverApprovalRecord> {
    let required = 1;
    try {
      ({ required } = await this.readRequest(runDir, waiverId));
    } catch {
      required = 1;
    }
    return this.approvals.get(runDir, waiverId, required);
  }

  async approveLink(
    token: string,
    actor: SessionUser,
    meta: ApproveLinkMeta,
  ): Promise<ApproveLinkResult> {
    const initial = this.assertActiveLink(
      await this.links.findByToken(token),
    );
    const { required } = await this.readRequest(
      initial.run_dir,
      initial.waiver_id,
    );
    return this.lock.run(
      lockKey(initial.run_dir, initial.waiver_id),
      async () => {
        const link = this.assertActiveLink(
          await this.links.findByToken(token),
        );
        const approval = await this.approvals.addApproval(
          link.run_dir,
          link.waiver_id,
          required,
          {
            tp_user_id: actor.id,
            tp_user_name: actor.name,
            at: new Date().toISOString(),
            link_id: link.link_id,
          },
        );
        await this.links.useLink(token, actor);
        const auditActor = {
          provider: 'tp',
          id: actor.id,
          name: actor.name,
          email: actor.email,
        };
        appendWaiverAudit(link.run_dir, {
          action: 'approved',
          waiver_id: link.waiver_id,
          link_id: link.link_id,
          actor: auditActor,
          ip: meta.ip,
          user_agent: meta.userAgent,
          result: 'ok',
        });
        if (approval.approvals.length < required) {
          return {
            status: 'pending_approval',
            approvals: approval.approvals.map((item) => ({
              id: item.tp_user_id,
              name: item.tp_user_name,
              at: item.at,
            })),
            required_approvers: required,
          };
        }

        const { request } = await this.readRequest(
          link.run_dir,
          link.waiver_id,
        );
        const derived: Record<string, unknown> = {
          ...request,
          waiver_id: link.waiver_id,
          approved_by: approval.approvals.map(
            (item) => item.tp_user_name,
          ),
          approved_at: new Date().toISOString(),
        };
        const dir = join(link.run_dir, 'waiver-links');
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const inputFile = join(
          dir,
          `${link.link_id.slice('sha256:'.length)}.request.json`,
        );
        await writeFile(
          inputFile,
          `${JSON.stringify(derived, null, 2)}\n`,
          { mode: 0o600 },
        );
        appendWaiverAudit(link.run_dir, {
          action: 'sign_attempted',
          waiver_id: link.waiver_id,
          link_id: link.link_id,
          actor: auditActor,
          result: 'ok',
        });
        try {
          await this.invoke.approveWaiver(
            link.run_dir,
            inputFile,
            actor.name,
          );
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          await this.approvals.markError(
            link.run_dir,
            link.waiver_id,
            required,
            message,
          );
          appendWaiverAudit(link.run_dir, {
            action: 'sign_failed',
            waiver_id: link.waiver_id,
            link_id: link.link_id,
            actor: auditActor,
            result: 'error',
            error: message,
          });
          return { status: 'sign_failed', error: message };
        }
        await this.approvals.markSigned(
          link.run_dir,
          link.waiver_id,
          required,
        );
        appendWaiverAudit(link.run_dir, {
          action: 'signed',
          waiver_id: link.waiver_id,
          link_id: link.link_id,
          actor: auditActor,
          result: 'ok',
        });
        try {
          await this.onSigned?.(link.run_dir);
        } catch {
          // Watcher registration is best effort; the signature is done.
        }

        let coverage: CoverageCheckResult;
        try {
          coverage = await this.invoke.checkCoverage(link.run_dir);
          appendWaiverAudit(link.run_dir, {
            action: 'coverage_checked',
            waiver_id: link.waiver_id,
            link_id: link.link_id,
            actor: auditActor,
            result: 'ok',
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          appendWaiverAudit(link.run_dir, {
            action: 'coverage_failed',
            waiver_id: link.waiver_id,
            link_id: link.link_id,
            actor: auditActor,
            result: 'error',
            error: message,
          });
          return {
            status: 'signed_coverage_failed',
            waiver_id: link.waiver_id,
            coverage_error: message,
          };
        }

        let gate: GateCheckResult;
        try {
          gate = await this.invoke.checkGate(link.run_dir, 'G4');
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          gate = {
            gate: 'G4',
            status: 'error',
            blockers: [message],
            warnings: [],
          };
        }
        appendWaiverAudit(link.run_dir, {
          action: 'gate_checked',
          waiver_id: link.waiver_id,
          link_id: link.link_id,
          actor: auditActor,
          result: gate.status === 'pass' ? 'ok' : 'error',
          error:
            gate.status === 'pass' ? null : gate.blockers.join('；'),
        });
        return {
          status:
            gate.status === 'pass' ? 'signed' : 'signed_gate_failed',
          waiver_id: link.waiver_id,
          coverage,
          gate,
        };
      },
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
