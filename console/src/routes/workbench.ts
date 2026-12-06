import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { workbenchView } from '../workbench.js';

export async function workbenchRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/workbench', async () => workbenchView(config));
}
