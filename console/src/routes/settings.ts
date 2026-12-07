import type { FastifyInstance } from 'fastify';
import { delimiter } from 'node:path';
import type { ConsoleConfig } from '../config.js';

export async function settingsRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/settings', async () => ({
    root: config.root,
    pluginRoot: config.pluginRoot,
    productRoot: config.productRoot,
    productDirs: config.productDirs,
    rulesRoot: config.rulesRoot,
    rulesOverlay: config.rulesOverlay,
    allowedRoots: process.env.ATD_ALLOWED_ROOTS
      ? process.env.ATD_ALLOWED_ROOTS.split(delimiter).filter(Boolean)
      : [],
    nodeBin: config.nodeBin,
    host: config.host,
    port: config.port,
    tokenSet: config.token.length > 0,
    authMode: config.authMode,
    publicUrl: config.publicUrl,
  }));
}
