import Fastify, { type FastifyInstance } from 'fastify';
import type { ConsoleConfig } from './config.js';
import { authHook } from './auth.js';
import { healthRoutes } from './routes/health.js';
import { runRoutes } from './routes/runs.js';
import { artifactRoutes } from './routes/artifacts.js';
import { viewRoutes } from './routes/views.js';
import { agentRoutes } from './routes/agents.js';
import { capabilityRoutes } from './routes/capabilities.js';
import { ruleRoutes } from './routes/rules.js';
import { eventRoutes } from './routes/events.js';
import { settingsRoutes } from './routes/settings.js';
import { HttpError } from './errors.js';

export function buildServer(config: ConsoleConfig): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addHook('preHandler', authHook(config));
  app.register(healthRoutes);
  app.register(async (instance) => {
    await runRoutes(instance, config);
  });
  app.register(async (instance) => {
    await artifactRoutes(instance, config);
  });
  app.register(async (instance) => {
    await viewRoutes(instance, config);
  });
  app.register(async (instance) => {
    await agentRoutes(instance, config);
  });
  app.register(async (instance) => {
    await capabilityRoutes(instance, config);
  });
  app.register(async (instance) => {
    await ruleRoutes(instance, config);
  });
  app.register(async (instance) => {
    await eventRoutes(instance, config);
  });
  app.register(async (instance) => {
    await settingsRoutes(instance, config);
  });
  app.setNotFoundHandler((_request, reply) => {
    return reply
      .status(404)
      .send({ error: 'not_found', message: 'route not found' });
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply
        .status(error.statusCode)
        .send({ error: error.code, message: error.message });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.status(status).send({
        error: 'invalid_request',
        message: error instanceof Error ? error.message : 'invalid request',
      });
    }
    return reply
      .status(500)
      .send({ error: 'internal', message: 'internal error' });
  });
  return app;
}
