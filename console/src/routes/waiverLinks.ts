import type { FastifyInstance, FastifyRequest } from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { assertJsonWrite } from '../origin.js';
import { extractWaiverRequests } from '../runWaivers.js';
import type { SessionUser } from '../sessions.js';
import type { WaiverToolInvoker } from '../toolPlane.js';
import { appendWaiverAudit } from '../waiverAudit.js';
import { isRunDirAllowed } from '../waiverAccess.js';
import type { WaiverApprovalStore } from '../waiverApprovals.js';
import { WaiverService } from '../waiverService.js';
import type { WaiverLinkStore } from '../waiverLinks.js';
import type { WorkspaceManager } from '../workspaces.js';
import { runDirFor } from './artifacts.js';

export interface WaiverLinkRouteDeps {
  config: ConsoleConfig;
  workspaces: WorkspaceManager;
  links: WaiverLinkStore;
  approvals: WaiverApprovalStore;
  service: WaiverService;
  invoke: WaiverToolInvoker;
}

function requireOAuth(config: ConsoleConfig): void {
  if (config.authMode !== 'oauth') {
    throw new HttpError(
      409,
      'link_requires_oauth',
      '链接审批仅在 TP OAuth 模式可用',
    );
  }
}

function requireUser(request: FastifyRequest): SessionUser {
  if (!request.user) {
    throw new HttpError(401, 'unauthorized', 'login required');
  }
  return request.user;
}

function userAgent(request: FastifyRequest): string {
  const value = request.headers['user-agent'];
  return typeof value === 'string' ? value : '';
}

function linkStatusError(status: string): never {
  const code =
    status === 'used'
      ? 'link_used'
      : status === 'expired'
        ? 'link_expired'
        : 'link_revoked';
  throw new HttpError(410, code, `${code}: 审批链接已失效`);
}

async function requestForLink(
  runDir: string,
  waiverId: string,
): Promise<Record<string, unknown>> {
  let data: unknown;
  try {
    data = JSON.parse(
      await readFile(join(runDir, 'waiver-requests.json'), 'utf8'),
    ) as unknown;
  } catch {
    throw new HttpError(404, 'waiver_not_found', '豁免请求不存在');
  }
  const requests = extractWaiverRequests(data);
  const request = requests.find(
    (row) =>
      String(row.waiver_id ?? '') === waiverId ||
      String(row.obligation_id ?? '') === waiverId,
  );
  if (!request) {
    throw new HttpError(404, 'waiver_not_found', '豁免请求不存在');
  }
  return request;
}

export async function waiverLinkRoutes(
  app: FastifyInstance,
  deps: WaiverLinkRouteDeps,
): Promise<void> {
  const { config, workspaces, links, approvals, service, invoke } = deps;

  app.post(
    '/api/runs/:projectId/:runId/waivers/:waiverId/links',
    async (request) => {
      requireOAuth(config);
      assertJsonWrite(request, config);
      const user = requireUser(request);
      const { projectId, runId, waiverId } = request.params as {
        projectId: string;
        runId: string;
        waiverId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      return service.generateLinks(runDir, projectId, runId, waiverId, {
        id: user.id,
        name: user.name,
      });
    },
  );

  app.delete(
    '/api/runs/:projectId/:runId/waivers/:waiverId/links',
    async (request) => {
      requireOAuth(config);
      assertJsonWrite(request, config);
      requireUser(request);
      const { projectId, runId, waiverId } = request.params as {
        projectId: string;
        runId: string;
        waiverId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      await links.revokeForWaiver(runDir, waiverId);
      appendWaiverAudit(runDir, {
        action: 'link_revoked',
        waiver_id: waiverId,
        result: 'ok',
      });
      return { ok: true };
    },
  );

  app.post(
    '/api/runs/:projectId/:runId/waivers/:waiverId/approvals/reset',
    async (request) => {
      requireOAuth(config);
      assertJsonWrite(request, config);
      const user = requireUser(request);
      const { projectId, runId, waiverId } = request.params as {
        projectId: string;
        runId: string;
        waiverId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      await service.resetApprovals(runDir, waiverId, {
        id: user.id,
        name: user.name,
      });
      return { ok: true };
    },
  );

  app.post(
    '/api/runs/:projectId/:runId/gates/G4/run',
    async (request) => {
      assertJsonWrite(request, config);
      const { projectId, runId } = request.params as {
        projectId: string;
        runId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      return invoke.checkGate(runDir, 'G4');
    },
  );

  app.get('/api/waiver-links/:token', async (request) => {
    requireOAuth(config);
    requireUser(request);
    const { token } = request.params as { token: string };
    const link = await links.findByToken(token);
    if (!link) {
      throw new HttpError(404, 'invalid_link', 'invalid_link: 审批链接不存在');
    }
    if (link.status !== 'active') {
      linkStatusError(link.status);
    }
    const roots = await workspaces.productRoots();
    if (!(await isRunDirAllowed(link.run_dir, roots))) {
      throw new HttpError(
        410,
        'workspace_unavailable',
        '运行目录不在已注册工作区中',
      );
    }
    const waiver = await requestForLink(link.run_dir, link.waiver_id);
    const required =
      String(waiver.risk_level ?? '').toUpperCase() === 'CRITICAL'
        ? 2
        : 1;
    const approval = await approvals.get(
      link.run_dir,
      link.waiver_id,
      required,
    );
    return {
      link: {
        link_id: link.link_id,
        waiver_id: link.waiver_id,
        expires_at: link.expires_at,
        status: link.status,
      },
      waiver,
      approvals: approval.approvals.map((item) => ({
        id: item.tp_user_id,
        name: item.tp_user_name,
        at: item.at,
      })),
      requiredApprovers: required,
      canApprove:
        link.status === 'active' && approval.status !== 'signed',
      status: link.status,
    };
  });

  app.post('/api/waiver-links/:token/approve', async (request, reply) => {
    requireOAuth(config);
    assertJsonWrite(request, config);
    const user = requireUser(request);
    const { token } = request.params as { token: string };
    const result = await service.approveLink(token, user, {
      ip: request.ip,
      userAgent: userAgent(request),
    });
    if (result.status === 'pending_approval') {
      return reply.status(202).send(result);
    }
    if (result.status === 'sign_failed') {
      return reply.status(422).send({
        ...result,
        error: 'sign_failed',
        message: result.error,
      });
    }
    return result;
  });
}
