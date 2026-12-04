import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { effectiveRules, getRule, listRules } from '../rulesStore.js';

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
}
