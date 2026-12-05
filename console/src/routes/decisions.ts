import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { assertJsonWrite } from '../origin.js';
import {
  answerDecision,
  getDecision,
  listDecisions,
} from '../toolPlane.js';
import { runDirFor } from './artifacts.js';

const ANSWER_STATUS: Record<string, number> = {
  invalid_request: 400,
  invalid_option: 400,
  unknown_decision: 404,
  already_answered: 409,
  expired: 410,
  locked: 423,
  io_error: 500,
};

export async function decisionRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/decisions', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const query = request.query as Record<string, unknown>;
    const status = typeof query.status === 'string' ? query.status : undefined;
    const runDir = await runDirFor(config, projectId, runId);
    return listDecisions(config, runDir, status);
  });

  app.get(
    '/api/runs/:projectId/:runId/decisions/:decisionId',
    async (request) => {
      const { projectId, runId, decisionId } = request.params as {
        projectId: string;
        runId: string;
        decisionId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      return getDecision(config, runDir, decisionId);
    },
  );

  app.post(
    '/api/runs/:projectId/:runId/decisions/:decisionId/answer',
    async (request, reply) => {
      assertJsonWrite(request, config);
      const { projectId, runId, decisionId } = request.params as {
        projectId: string;
        runId: string;
        decisionId: string;
      };
      const body = request.body as
        | { option_id?: unknown; custom?: unknown }
        | null
        | undefined;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'invalid_request', 'body 必须是 JSON 对象');
      }
      if (
        body.option_id !== undefined &&
        typeof body.option_id !== 'string'
      ) {
        throw new HttpError(400, 'invalid_request', 'option_id 必须是字符串');
      }
      if (body.custom !== undefined && typeof body.custom !== 'string') {
        throw new HttpError(400, 'invalid_request', 'custom 必须是字符串');
      }
      const optionId =
        typeof body.option_id === 'string' && body.option_id.length > 0
          ? body.option_id
          : undefined;
      const custom =
        typeof body.custom === 'string' && body.custom.length > 0
          ? body.custom
          : undefined;
      if ((optionId === undefined) === (custom === undefined)) {
        throw new HttpError(
          400,
          'invalid_request',
          '必须且只能提供 option_id 或 custom',
        );
      }

      const runDir = await runDirFor(config, projectId, runId);
      const result = await answerDecision(config, runDir, decisionId, {
        option_id: optionId,
        custom,
      });
      if (result.ok) {
        return result;
      }
      return reply
        .status(ANSWER_STATUS[result.error] ?? 500)
        .send(result);
    },
  );
}
