/** TP OAuth2 授权码流程与 state 存储。 */
import { randomBytes } from 'node:crypto';

import type { TpOAuthConfig } from './config.js';
import type { SessionUser } from './sessions.js';

export interface OAuthClient {
  authorizationUrl(input: { state: string; redirectUri: string }): string;
  exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<{ accessToken: string }>;
  fetchUser(accessToken: string): Promise<SessionUser>;
}

export class OAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthError';
  }
}

export function createOAuthClient(config: TpOAuthConfig): OAuthClient {
  return {
    authorizationUrl({ state, redirectUri }) {
      const url = new URL(config.authorizeUrl);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      if (config.scope) {
        url.searchParams.set('scope', config.scope);
      }
      return url.toString();
    },

    async exchangeCode({ code, redirectUri }) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: config.clientId,
        client_secret: config.clientSecret,
      });
      const response = await fetch(config.tokenUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new OAuthError(`token endpoint returned ${response.status}`);
      }
      const data = (await response.json()) as Record<string, unknown>;
      const accessToken =
        typeof data.access_token === 'string' ? data.access_token : '';
      if (!accessToken) {
        throw new OAuthError('token endpoint returned no access_token');
      }
      return { accessToken };
    },

    async fetchUser(accessToken) {
      const response = await fetch(config.userInfoUrl, {
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new OAuthError(`userinfo endpoint returned ${response.status}`);
      }
      const data = (await response.json()) as Record<string, unknown>;
      const rawId = data[config.userIdField];
      const id =
        typeof rawId === 'string' || typeof rawId === 'number'
          ? String(rawId)
          : '';
      if (!id) {
        throw new OAuthError(`userinfo missing ${config.userIdField}`);
      }
      const rawName = data[config.userNameField];
      const name =
        typeof rawName === 'string' && rawName.trim() ? rawName : id;
      const rawEmail = data.email;
      const email =
        typeof rawEmail === 'string' && rawEmail.trim() ? rawEmail : null;
      return { id, name, email };
    },
  };
}

export interface OAuthStateStoreOptions {
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}

const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_STATE_MAX = 1000;

export class OAuthStateStore {
  private readonly states = new Map<
    string,
    { returnTo: string; expiresAt: number }
  >();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: OAuthStateStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_STATE_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_STATE_MAX;
  }

  create(returnTo: string): string {
    const now = this.now();
    const state = randomBytes(32).toString('base64url');
    this.states.set(state, { returnTo, expiresAt: now + this.ttlMs });
    if (this.states.size > this.maxEntries) {
      for (const [key, value] of this.states) {
        if (value.expiresAt <= now) {
          this.states.delete(key);
        }
      }
      while (this.states.size > this.maxEntries) {
        const oldest = this.states.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        this.states.delete(oldest);
      }
    }
    return state;
  }

  consume(state: string): string | null {
    if (!state) {
      return null;
    }
    const record = this.states.get(state);
    if (!record) {
      return null;
    }
    this.states.delete(state);
    if (record.expiresAt <= this.now()) {
      return null;
    }
    return record.returnTo;
  }
}

/** 只允许同源相对路径，防止开放重定向。 */
export function safeReturnTo(raw: string | undefined): string {
  if (!raw) {
    return '/';
  }
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return '/';
  }
  return raw;
}
