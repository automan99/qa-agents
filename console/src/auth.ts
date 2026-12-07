import type { FastifyRequest } from 'fastify';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';
import {
  SESSION_COOKIE,
  parseCookieHeader,
  type SessionStore,
  type SessionUser,
} from './sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

export function authHook(
  config: ConsoleConfig,
  sessions: SessionStore,
): (request: FastifyRequest) => Promise<void> {
  return async function auth(request: FastifyRequest): Promise<void> {
    const path = request.raw.url?.split('?')[0] ?? '';
    if (!(path === '/api' || path.startsWith('/api/'))) {
      return;
    }
    if (request.method === 'GET' && path === '/api/health') {
      return;
    }
    if (path === '/api/auth' || path.startsWith('/api/auth/')) {
      return;
    }
    if (config.authMode === 'oauth') {
      const cookieHeader =
        typeof request.headers.cookie === 'string'
          ? request.headers.cookie
          : undefined;
      const cookies = parseCookieHeader(cookieHeader);
      const session = sessions.get(cookies[SESSION_COOKIE] ?? '');
      if (!session) {
        throw new HttpError(401, 'unauthorized', 'login required', {
          login_url: '/api/auth/login',
        });
      }
      request.user = session.user;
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
