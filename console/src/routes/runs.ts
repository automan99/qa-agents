import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { getRun, listProjects, listRuns } from '../runStore.js';

export async function runRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/projects', async () => ({
    items: await listProjects(config),
  }));
  app.get('/api/runs', async () => ({
    items: await listRuns(config),
  }));
  app.get('/api/runs/:projectId/:runId', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    return getRun(config, projectId, runId);
  });
}
