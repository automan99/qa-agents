import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import {
  eventStream,
  formatSse,
  readEventsAfter,
  readLogs,
} from '../eventBus.js';
import { runDirFor } from './artifacts.js';

export async function eventRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/events', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const after = Number((request.query as Record<string, unknown>).after ?? 0);
    if (!Number.isFinite(after) || after < 0) {
      throw new HttpError(400, 'invalid_offset', 'after must be a non-negative number');
    }
    const runDir = await runDirFor(config, projectId, runId);
    return readEventsAfter(runDir, after);
  });

  app.get('/api/runs/:projectId/:runId/logs', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const query = request.query as Record<string, unknown>;
    const phase = typeof query.phase === 'string' && query.phase ? query.phase : undefined;
    const parsedLimit = Number(query.limit ?? 200);
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.floor(parsedLimit), 1000)
        : 200;
    const runDir = await runDirFor(config, projectId, runId);
    return { events: await readLogs(runDir, { phase, limit }) };
  });

  app.get('/api/events', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const projectId = typeof query.projectId === 'string' ? query.projectId : '';
    const runId = typeof query.runId === 'string' ? query.runId : '';
    if (!projectId || !runId) {
      throw new HttpError(
        400,
        'invalid_request',
        'projectId and runId are required',
      );
    }
    const runDir = await runDirFor(config, projectId, runId);
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const controller = new AbortController();
    request.raw.on('close', () => controller.abort());
    const heartbeat = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(': heartbeat\n\n');
      }
    }, 15_000);
    try {
      for await (const events of eventStream(runDir, controller.signal)) {
        if (reply.raw.writableEnded) {
          break;
        }
        reply.raw.write(formatSse(events));
      }
    } finally {
      clearInterval(heartbeat);
      controller.abort();
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
    return reply;
  });
}
