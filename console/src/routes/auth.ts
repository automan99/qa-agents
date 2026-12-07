import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import {
  OAuthError,
  OAuthStateStore,
  safeReturnTo,
  type OAuthClient,
} from '../oauth.js';
import {
  SESSION_COOKIE,
  parseCookieHeader,
  serializeClearSessionCookie,
  serializeSessionCookie,
  type SessionStore,
} from '../sessions.js';

function cookieHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.join('; ');
  }
  return undefined;
}

export async function authRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
  sessions: SessionStore,
  oauthClient: OAuthClient | null,
): Promise<void> {
  const states = new OAuthStateStore();

  app.get('/api/auth/me', async (request) => {
    if (config.authMode !== 'oauth') {
      return { authenticated: true, authMode: 'token', user: null };
    }
    const cookies = parseCookieHeader(cookieHeader(request.headers.cookie));
    const session = sessions.get(cookies[SESSION_COOKIE] ?? '');
    return {
      authenticated: session !== null,
      authMode: 'oauth',
      user: session?.user ?? null,
    };
  });

  app.get('/api/auth/login', async (request, reply) => {
    if (
      config.authMode !== 'oauth' ||
      oauthClient === null ||
      config.publicUrl === null
    ) {
      throw new HttpError(
        404,
        'oauth_not_configured',
        '当前控制台未启用 TP OAuth 登录',
      );
    }
    const query = request.query as Record<string, unknown>;
    const returnTo = safeReturnTo(
      typeof query.return_to === 'string' ? query.return_to : undefined,
    );
    const state = states.create(returnTo);
    const redirectUri = `${config.publicUrl}/api/auth/callback`;
    return reply.redirect(
      oauthClient.authorizationUrl({ state, redirectUri }),
    );
  });

  app.get('/api/auth/callback', async (request, reply) => {
    if (
      config.authMode !== 'oauth' ||
      oauthClient === null ||
      config.publicUrl === null
    ) {
      throw new HttpError(
        404,
        'oauth_not_configured',
        '当前控制台未启用 TP OAuth 登录',
      );
    }
    const query = request.query as Record<string, unknown>;
    const code = typeof query.code === 'string' ? query.code : '';
    const state = typeof query.state === 'string' ? query.state : '';
    const returnTo = states.consume(state);
    if (!code || returnTo === null) {
      throw new HttpError(
        400,
        'invalid_state',
        '登录状态无效或已过期，请重新登录',
      );
    }
    try {
      const redirectUri = `${config.publicUrl}/api/auth/callback`;
      const { accessToken } = await oauthClient.exchangeCode({
        code,
        redirectUri,
      });
      const user = await oauthClient.fetchUser(accessToken);
      const { id } = sessions.create(user);
      reply.header(
        'set-cookie',
        serializeSessionCookie(id, {
          secure: config.publicUrl.startsWith('https://'),
        }),
      );
      return reply.redirect(returnTo);
    } catch (error) {
      if (error instanceof OAuthError) {
        throw new HttpError(502, 'oauth_failed', error.message);
      }
      throw error;
    }
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const cookies = parseCookieHeader(cookieHeader(request.headers.cookie));
    const id = cookies[SESSION_COOKIE];
    if (id) {
      sessions.destroy(id);
    }
    reply.header('set-cookie', serializeClearSessionCookie());
    return { ok: true };
  });
}
