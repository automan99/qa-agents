import type { FastifyInstance } from 'fastify';
import { capabilitiesView } from '../capabilities.js';
import type { ConsoleConfig } from '../config.js';

export async function capabilityRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/capabilities', async () => capabilitiesView(config));
}
