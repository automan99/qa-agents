import Fastify, { type FastifyInstance } from 'fastify';
import type { ConsoleConfig } from './config.js';
import { authHook } from './auth.js';
import { healthRoutes } from './routes/health.js';
import { HttpError } from './errors.js';

export function buildServer(config: ConsoleConfig): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addHook('preHandler', authHook(config));
  app.register(healthRoutes);
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply
        .status(error.statusCode)
        .send({ error: error.code, message: error.message });
    }
    return reply
      .status(500)
      .send({ error: 'internal', message: 'internal error' });
  });
  return app;
}
