/** 豁免审批链接的生成、重置与（后续任务）签署编排。 */
import { randomBytes } from 'node:crypto';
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

export interface WaiverSelfApprover {
  employee_id: string;
  name: string;
}

export type ApproveSelfDeclaredResult =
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

function lockKey(runDir: string): string {
  return runDir;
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
      lockKey(initial.run_dir),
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
        return this.finishSigning(
          link.run_dir,
          link.waiver_id,
          auditActor,
          { link_id: link.link_id },
        );
      },
    );
  }

  /**
   * 签署完成后的统一收尾：写 signed 审计、注册 watcher、跑覆盖与 G4。
   * 链接审批和 token 模式自报审批共用。
   */
  private async finishSigning(
    runDir: string,
    waiverId: string,
    auditActor: Record<string, unknown>,
    extra: Record<string, unknown>,
  ): Promise<ApproveSelfDeclaredResult> {
    appendWaiverAudit(runDir, {
      action: 'signed',
      waiver_id: waiverId,
      actor: auditActor,
      result: 'ok',
      ...extra,
    });
    try {
      await this.onSigned?.(runDir);
    } catch {
      // Watcher registration is best effort; the signature is done.
    }

    let coverage: CoverageCheckResult;
    try {
      coverage = await this.invoke.checkCoverage(runDir);
      appendWaiverAudit(runDir, {
        action: 'coverage_checked',
        waiver_id: waiverId,
        actor: auditActor,
        result: 'ok',
        ...extra,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      appendWaiverAudit(runDir, {
        action: 'coverage_failed',
        waiver_id: waiverId,
        actor: auditActor,
        result: 'error',
        error: message,
        ...extra,
      });
      return {
        status: 'signed_coverage_failed',
        waiver_id: waiverId,
        coverage_error: message,
      };
    }

    let gate: GateCheckResult;
    try {
      gate = await this.invoke.checkGate(runDir, 'G4');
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
    appendWaiverAudit(runDir, {
      action: 'gate_checked',
      waiver_id: waiverId,
      actor: auditActor,
      result: gate.status === 'pass' ? 'ok' : 'error',
      error: gate.status === 'pass' ? null : gate.blockers.join('；'),
      ...extra,
    });
    return {
      status:
        gate.status === 'pass' ? 'signed' : 'signed_gate_failed',
      waiver_id: waiverId,
      coverage,
      gate,
    };
  }

  /**
   * token 模式自报审批：工号 + 姓名由当前用户录入，控制台进程完成签名。
   * 身份未经 TP 验证，只能作为流程约束和审计线索。
   */
  async approveSelfDeclared(
    runDir: string,
    waiverId: string,
    approvers: WaiverSelfApprover[],
    meta: ApproveLinkMeta,
    note?: string | null,
  ): Promise<ApproveSelfDeclaredResult> {
    return this.lock.run(lockKey(runDir), async () => {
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
      if (approvers.length !== required) {
        throw new HttpError(
          400,
          'approvers_required',
          `需要 ${required} 名审批人`,
        );
      }
      const normalized = approvers.map((item) => ({
        employee_id: String(item.employee_id ?? '').trim(),
        name: String(item.name ?? '').trim(),
      }));
      if (
        normalized.some(
          (item) => item.employee_id === '' || item.name === '',
        )
      ) {
        throw new HttpError(
          400,
          'invalid_approver',
          '工号和姓名不能为空',
        );
      }
      const names = normalized.map((item) => item.name);
      const employeeIds = normalized.map(
        (item) => item.employee_id,
      );
      if (
        new Set(names).size !== names.length ||
        new Set(employeeIds).size !== employeeIds.length
      ) {
        throw new HttpError(
          409,
          'duplicate_approver',
          'duplicate_approver: 审批人工号或姓名不能重复',
        );
      }

      const auditActor = {
        provider: 'self_declared',
        id: normalized[0].employee_id,
        name: normalized[0].name,
      };
      const trimmedNote =
        typeof note === 'string' && note.trim() !== ''
          ? note.trim().slice(0, 2000)
          : null;
      for (const approver of normalized) {
        appendWaiverAudit(runDir, {
          action: 'approved',
          waiver_id: waiverId,
          source: 'self_declared',
          actor: {
            provider: 'self_declared',
            id: approver.employee_id,
            name: approver.name,
          },
          verified: false,
          note: trimmedNote,
          ip: meta.ip,
          user_agent: meta.userAgent,
          result: 'ok',
        });
      }

      const derived: Record<string, unknown> = {
        ...request,
        waiver_id: waiverId,
        approved_by: names,
        approved_at: new Date().toISOString(),
      };
      const dir = join(runDir, 'waiver-links');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const inputFile = join(
        dir,
        `self-declared-${randomBytes(8).toString('hex')}.request.json`,
      );
      await writeFile(
        inputFile,
        `${JSON.stringify(derived, null, 2)}\n`,
        { mode: 0o600 },
      );
      appendWaiverAudit(runDir, {
        action: 'sign_attempted',
        waiver_id: waiverId,
        source: 'self_declared',
        actor: auditActor,
        note: trimmedNote,
        ip: meta.ip,
        user_agent: meta.userAgent,
        result: 'ok',
      });
      try {
        await this.invoke.approveWaiver(
          runDir,
          inputFile,
          names.join('、'),
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);
        appendWaiverAudit(runDir, {
          action: 'sign_failed',
          waiver_id: waiverId,
          source: 'self_declared',
          actor: auditActor,
          note: trimmedNote,
          ip: meta.ip,
          user_agent: meta.userAgent,
          result: 'error',
          error: message,
        });
        return { status: 'sign_failed', error: message };
      }
      return this.finishSigning(runDir, waiverId, auditActor, {
        source: 'self_declared',
      });
    });
  }

  async generateLinks(
    runDir: string,
    projectId: string,
    runId: string,
    waiverId: string,
    actor: WaiverServiceActor,
  ): Promise<{ links: GeneratedWaiverLink[] }> {
    return this.lock.run(lockKey(runDir), async () => {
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
    await this.lock.run(lockKey(runDir), async () => {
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
