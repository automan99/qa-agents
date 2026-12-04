import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { readArtifact } from '../artifacts.js';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { safeJoin } from '../paths.js';
import { buildTree } from '../viewModels/tree.js';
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

const DEFAULT_LAYERS = ['UI', '系统', '子系统', 'EE'];

async function loadLayers(
  config: ConsoleConfig,
  projectId: string,
): Promise<string[]> {
  const file = safeJoin(
    config.root,
    'projects',
    projectId,
    'console',
    'structure.json',
  );
  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    if (
      Array.isArray(data.layers) &&
      data.layers.every((layer) => typeof layer === 'string')
    ) {
      return data.layers as string[];
    }
    throw new HttpError(422, 'invalid_structure', 'structure.layers must be strings');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return DEFAULT_LAYERS;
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

  app.get('/api/runs/:projectId/:runId/tree', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const type = (request.query as Record<string, unknown>).type;
    if (type !== 'test_points' && type !== 'test_cases') {
      throw new HttpError(
        400,
        'invalid_type',
        'type must be test_points or test_cases',
      );
    }
    const runDir = await runDirFor(config, projectId, runId);
    const requirementData = await loadArtifact(runDir, 'requirement-ir.json');
    const leafData = await loadArtifact(
      runDir,
      type === 'test_points' ? 'test-point-ir.json' : 'test-case-ir.json',
    );
    const requirements = requirementData.requirements;
    const leaves =
      type === 'test_points' ? leafData.test_points : leafData.test_cases;
    if (!Array.isArray(requirements)) {
      throw new HttpError(
        422,
        'invalid_artifact',
        'requirement_ir.requirements must be an array',
      );
    }
    if (!Array.isArray(leaves)) {
      throw new HttpError(422, 'invalid_artifact', 'leaf artifact must be an array');
    }
    const layers = await loadLayers(config, projectId);
    return {
      kind: 'tree',
      type,
      roots: buildTree(requirements, leaves, { type, layers }),
    };
  });
}
