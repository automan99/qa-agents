import type { FastifyInstance } from 'fastify';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { listArtifacts, readArtifact } from '../artifacts.js';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { assertId, safeJoin } from '../paths.js';

export async function runDirFor(
  config: ConsoleConfig,
  projectId: string,
  runId: string,
): Promise<string> {
  assertId(projectId, 'projectId');
  assertId(runId, 'runId');
  const runDir = safeJoin(config.root, 'projects', projectId, 'runs', runId);
  try {
    await stat(join(runDir, 'run.json'));
  } catch {
    throw new HttpError(
      404,
      'run_not_found',
      `run not found: ${projectId}/${runId}`,
    );
  }
  return runDir;
}

export async function artifactRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/artifacts', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return { items: await listArtifacts(runDir) };
  });

  app.get(
    '/api/runs/:projectId/:runId/artifacts/*',
    async (request) => {
      const { projectId, runId } = request.params as {
        projectId: string;
        runId: string;
      };
      const key = (request.params as Record<string, string>)['*'];
      const runDir = await runDirFor(config, projectId, runId);
      return readArtifact(runDir, key);
    },
  );
}
