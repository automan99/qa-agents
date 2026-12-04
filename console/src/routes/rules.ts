import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import {
  effectiveRules,
  getRule,
  listRules,
  saveRule,
  setRuleEnabled,
  type RuleSaveRequest,
} from '../rulesStore.js';

export async function ruleRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/rules/effective', async () => effectiveRules(config));
  app.get('/api/rules/conflicts', async () => {
    const result = await effectiveRules(config);
    return { conflicts: result.conflicts };
  });
  app.get('/api/rules', async () => ({ items: await listRules(config) }));
  app.get('/api/rules/:id', async (request) => {
    const { id } = request.params as { id: string };
    return getRule(config, id);
  });
  app.post('/api/rules', async (request, reply) => {
    const body = request.body as Partial<RuleSaveRequest> | undefined;
    if (!body || typeof body !== 'object' || !body.rule) {
      throw new HttpError(400, 'invalid_request', 'rule is required');
    }
    const result = await saveRule(config, {
      rule: body.rule as Record<string, unknown>,
      confirmDowngrade: body.confirmDowngrade === true,
    });
    if (result.ok) {
      return result;
    }
    return reply.status(409).send(result);
  });
  app.post('/api/rules/:id/enabled', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { enabled?: unknown } | undefined;
    if (!body || typeof body.enabled !== 'boolean') {
      throw new HttpError(400, 'invalid_request', 'enabled must be boolean');
    }
    const result = await setRuleEnabled(config, id, body.enabled);
    if (result.ok) {
      return result;
    }
    return reply.status(409).send(result);
  });
}
