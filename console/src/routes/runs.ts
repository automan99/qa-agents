import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { gateView } from '../runGates.js';
import { runOverview } from '../runOverview.js';
import { getRun, listProjects, listRuns } from '../runStore.js';
import { runDirFor } from './artifacts.js';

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
  app.get('/api/runs/:projectId/:runId/gates', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return gateView(runDir);
  });
  app.get('/api/runs/:projectId/:runId/overview', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return runOverview(config, runDir);
  });
}
