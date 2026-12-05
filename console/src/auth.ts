import type { FastifyRequest } from 'fastify';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';

export function authHook(
  config: ConsoleConfig,
): (request: FastifyRequest) => Promise<void> {
  return async function auth(request: FastifyRequest): Promise<void> {
    const path = request.raw.url?.split('?')[0] ?? '';
    if (!(path === '/api' || path.startsWith('/api/'))) {
      return;
    }
    if (request.method === 'GET' && path === '/api/health') {
      return;
    }
    let token = request.headers['x-atd-token'];
    if (Array.isArray(token)) {
      token = token[0];
    }
    if (!token && path === '/api/events') {
      const query = request.query as Record<string, unknown>;
      if (typeof query.token === 'string') {
        token = query.token;
      }
    }
    if (token !== config.token) {
      throw new HttpError(401, 'unauthorized', 'missing or invalid token');
    }
  };
}
