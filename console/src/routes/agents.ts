import type { FastifyInstance } from 'fastify';
import { agentsView } from '../agentsView.js';
import type { ConsoleConfig } from '../config.js';
import { runStatus } from '../toolPlane.js';
import { runDirFor } from './artifacts.js';

export async function agentRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/agents', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    const status = await runStatus(config, runDir);
    return agentsView(config, runDir, status);
  });
}
