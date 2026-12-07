import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { waiverView } from '../runWaivers.js';
import { runDirFor } from './artifacts.js';

export async function waiverRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/waivers', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return waiverView(config, runDir);
  });
}
