import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { assertJsonWrite } from '../origin.js';
import { waiverView } from '../runWaivers.js';
import type {
  WaiverSelfApprover,
  WaiverService,
} from '../waiverService.js';
import { runDirFor } from './artifacts.js';

export interface WaiverRouteDeps {
  service: WaiverService;
}

function userAgent(request: FastifyRequest): string {
  const value = request.headers['user-agent'];
  return typeof value === 'string' ? value.slice(0, 512) : 'unknown';
}

function parseApprovalBody(body: unknown): {
  approvers: WaiverSelfApprover[];
  note: string | null;
} {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(
      400,
      'invalid_body',
      '请求体必须是 JSON 对象',
    );
  }
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.approvers)) {
    throw new HttpError(400, 'invalid_body', 'approvers 必须是数组');
  }
  const approvers = record.approvers.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new HttpError(
        400,
        'invalid_body',
        'approvers 项必须是对象',
      );
    }
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.employee_id !== 'string' ||
      typeof entry.name !== 'string'
    ) {
      throw new HttpError(
        400,
        'invalid_body',
        'approvers 项需要 employee_id 和 name 字符串',
      );
    }
    return {
      employee_id: entry.employee_id,
      name: entry.name,
    };
  });
  if (
    record.note !== undefined &&
    record.note !== null &&
    typeof record.note !== 'string'
  ) {
    throw new HttpError(400, 'invalid_body', 'note 必须是字符串');
  }
  return {
    approvers,
    note: typeof record.note === 'string' ? record.note : null,
  };
}

export async function waiverRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
  deps: WaiverRouteDeps,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/waivers', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return waiverView(config, runDir);
  });

  app.post(
    '/api/runs/:projectId/:runId/waivers/:waiverId/approve',
    async (request, reply) => {
      if (config.authMode !== 'token') {
        throw new HttpError(
          409,
          'self_approval_requires_token',
          'self_approval_requires_token: 自报审批只在 token 模式可用',
        );
      }
      assertJsonWrite(request, config);
      const { projectId, runId, waiverId } = request.params as {
        projectId: string;
        runId: string;
        waiverId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      const { approvers, note } = parseApprovalBody(request.body);
      const result = await deps.service.approveSelfDeclared(
        runDir,
        waiverId,
        approvers,
        {
          ip: request.ip,
          userAgent: userAgent(request),
        },
        note,
      );
      if (result.status === 'sign_failed') {
        return reply.status(422).send({
          ...result,
          error: 'sign_failed',
          message: result.error,
        });
      }
      return result;
    },
  );
}
