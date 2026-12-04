import type { FastifyInstance } from 'fastify';
import { readArtifact } from '../artifacts.js';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { requirementsView } from '../viewModels/requirements.js';
import { strategyView } from '../viewModels/strategy.js';
import { testCasesView } from '../viewModels/testCases.js';
import { testPointsView } from '../viewModels/testPoints.js';
import { runDirFor } from './artifacts.js';

async function loadArtifact(runDir: string, key: string): Promise<Record<string, unknown>> {
  try {
    const artifact = await readArtifact(runDir, key);
    return artifact.data as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) {
      throw new HttpError(404, 'artifact_not_found', `missing artifact: ${key}`);
    }
    throw error;
  }
}

export async function viewRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get(
    '/api/runs/:projectId/:runId/views/requirements',
    async (request) => {
      const { projectId, runId } = request.params as {
        projectId: string;
        runId: string;
      };
      const runDir = await runDirFor(config, projectId, runId);
      const data = await loadArtifact(runDir, 'requirement-ir.json');
      let traceability: Record<string, unknown> | undefined;
      try {
        traceability = await loadArtifact(runDir, 'traceability.json');
      } catch {
        traceability = undefined;
      }
      return requirementsView(data, traceability);
    },
  );

  app.get('/api/runs/:projectId/:runId/views/strategy', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return strategyView(await loadArtifact(runDir, 'strategy-ir.json'));
  });

  app.get('/api/runs/:projectId/:runId/views/test-points', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return testPointsView(await loadArtifact(runDir, 'test-point-ir.json'));
  });

  app.get('/api/runs/:projectId/:runId/views/test-cases', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return testCasesView(await loadArtifact(runDir, 'test-case-ir.json'));
  });
}
