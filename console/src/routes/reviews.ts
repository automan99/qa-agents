import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { assertJsonWrite } from '../origin.js';
import { safeJoin } from '../paths.js';
import {
  getHitl,
  getReview,
  listReviews,
  markReviewItem,
  setHitl,
  submitReview,
  unmarkReviewItem,
  type HitlConfig,
} from '../toolPlane.js';
import { runDirFor } from './artifacts.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 校验项目路径，避免把路径穿越参数传给 CLI。 */
function projectConfigPath(config: ConsoleConfig, projectId: string): string {
  return safeJoin(config.root, 'projects', projectId, 'config.json');
}

function parseMarkBody(body: unknown): {
  item_id: string;
  note: string;
  suggestion?: string;
} {
  if (!isRecord(body)) {
    throw new HttpError(400, 'invalid_request', 'body 必须是 JSON 对象');
  }
  if (typeof body.item_id !== 'string' || body.item_id.length === 0) {
    throw new HttpError(400, 'invalid_request', 'item_id 必须是非空字符串');
  }
  if (typeof body.note !== 'string') {
    throw new HttpError(400, 'invalid_request', 'note 必须是字符串');
  }
  if (
    body.suggestion !== undefined &&
    body.suggestion !== null &&
    typeof body.suggestion !== 'string'
  ) {
    throw new HttpError(400, 'invalid_request', 'suggestion 必须是字符串');
  }
  return {
    item_id: body.item_id,
    note: body.note,
    suggestion:
      typeof body.suggestion === 'string' ? body.suggestion : undefined,
  };
}

function parseHitlBody(body: unknown): Partial<HitlConfig> {
  if (!isRecord(body)) {
    throw new HttpError(400, 'invalid_request', 'body 必须是 JSON 对象');
  }
  const updates: Partial<HitlConfig> = {};
  for (const stage of [
    'requirement',
    'strategy',
    'test_points',
    'cases',
  ] as const) {
    if (!(stage in body)) continue;
    const value = body[stage];
    if (typeof value !== 'boolean') {
      throw new HttpError(400, 'invalid_request', `hitl.${stage} 必须是布尔值`);
    }
    updates[stage] = value;
  }
  return updates;
}

export async function reviewRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/reviews', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const query = request.query as Record<string, unknown>;
    const stage =
      typeof query.stage === 'string' && query.stage.length > 0
        ? query.stage
        : undefined;
    const status =
      typeof query.status === 'string' && query.status.length > 0
        ? query.status
        : undefined;
    const allRounds =
      query.all_rounds === '1' || query.all_rounds === 'true';
    const runDir = await runDirFor(config, projectId, runId);
    return listReviews(config, runDir, { stage, status, allRounds });
  });

  app.get(
    '/api/runs/:projectId/:runId/reviews/:reviewId',
    async (request) => {
      const { projectId, runId, reviewId } = request.params as {
        projectId: string;
        runId: string;
        reviewId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      return getReview(config, runDir, { id: reviewId });
    },
  );

  app.post(
    '/api/runs/:projectId/:runId/reviews/:reviewId/marks',
    async (request) => {
      assertJsonWrite(request, config);
      const { projectId, runId, reviewId } = request.params as {
        projectId: string;
        runId: string;
        reviewId: string;
      };
      const body = parseMarkBody(request.body);
      const runDir = await runDirFor(config, projectId, runId);
      return markReviewItem(config, runDir, reviewId, body);
    },
  );

  app.delete(
    '/api/runs/:projectId/:runId/reviews/:reviewId/marks/:itemId',
    async (request) => {
      // The web client sends an empty JSON object so DELETE uses the same
      // content-type and same-origin guard as the other review writes.
      assertJsonWrite(request, config);
      const { projectId, runId, reviewId, itemId } = request.params as {
        projectId: string;
        runId: string;
        reviewId: string;
        itemId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      return unmarkReviewItem(config, runDir, reviewId, itemId);
    },
  );

  app.post(
    '/api/runs/:projectId/:runId/reviews/:reviewId/submit',
    async (request) => {
      assertJsonWrite(request, config);
      const { projectId, runId, reviewId } = request.params as {
        projectId: string;
        runId: string;
        reviewId: string;
      };
      if (
        request.body !== undefined &&
        request.body !== null &&
        !isRecord(request.body)
      ) {
        throw new HttpError(400, 'invalid_request', 'body 必须是 JSON 对象');
      }
      const runDir = await runDirFor(config, projectId, runId);
      return submitReview(config, runDir, reviewId, request.user?.name);
    },
  );

  app.get('/api/projects/:projectId/hitl', async (request) => {
    const { projectId } = request.params as { projectId: string };
    projectConfigPath(config, projectId);
    return getHitl(config, projectId);
  });

  app.put('/api/projects/:projectId/hitl', async (request) => {
    assertJsonWrite(request, config);
    const { projectId } = request.params as { projectId: string };
    projectConfigPath(config, projectId);
    const updates = parseHitlBody(request.body);
    return setHitl(config, projectId, updates);
  });
}
