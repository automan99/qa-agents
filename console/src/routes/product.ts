import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { listCases, readCase } from '../product/cases.js';
import { readProductFile } from '../product/files.js';
import {
  getRequirement,
  listRequirements,
  productOverview,
} from '../product/requirements.js';
import { findScriptForCase, readScript } from '../product/scripts.js';

function requiredQuery(request: FastifyRequest, name: string): string {
  const value = (request.query as Record<string, unknown>)[name];
  if (typeof value !== 'string' || value === '') {
    throw new HttpError(400, 'invalid_request', `missing ${name}`);
  }
  return value;
}

function optionalQuery(
  request: FastifyRequest,
  name: string,
): string | undefined {
  const value = (request.query as Record<string, unknown>)[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export async function productRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/product/overview', async () => productOverview(config));

  app.get('/api/product/requirements', async () => ({
    items: (await listRequirements(config)).items,
  }));

  app.get('/api/product/requirement', async (request) =>
    getRequirement(config, requiredQuery(request, 'path')),
  );

  app.get('/api/product/cases', async (request) =>
    listCases(config, optionalQuery(request, 'requirement')),
  );

  app.get('/api/product/case', async (request) => {
    const requirement = requiredQuery(request, 'requirement');
    const file = requiredQuery(request, 'file');
    const id = requiredQuery(request, 'id');
    const detail = await readCase(config, requirement, file, id);
    return {
      ...detail,
      script: await findScriptForCase(config, requirement, detail.caseCode),
    };
  });

  app.get('/api/product/script', async (request) =>
    readScript(
      config,
      requiredQuery(request, 'requirement'),
      requiredQuery(request, 'file'),
    ),
  );

  app.get('/api/product/file', async (request) => {
    const kind = requiredQuery(request, 'kind');
    if (kind !== 'design' && kind !== 'keyword' && kind !== 'resource') {
      throw new HttpError(400, 'invalid_request', 'invalid kind');
    }
    return readProductFile(config, kind, requiredQuery(request, 'path'));
  });
}
