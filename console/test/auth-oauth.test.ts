import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { OAuthClient } from '../src/oauth.js';
import { safeReturnTo } from '../src/oauth.js';
import { SessionStore } from '../src/sessions.js';
import { TOKEN } from './helpers.js';

class FakeOAuthClient implements OAuthClient {
  authorizationUrl({
    state,
    redirectUri,
  }: {
    state: string;
    redirectUri: string;
  }): string {
    return `${redirectUri}?state=${state}`;
  }
  async exchangeCode(): Promise<{ accessToken: string }> {
    return { accessToken: 'at' };
  }
  async fetchUser() {
    return { id: 'tp-1', name: '张三', email: 'z@example.com' };
  }
}

test('login redirects to TP and callback creates a session', async () => {
  const sessions = new SessionStore();
  const app = buildServer(
    loadConfig({
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
    }),
    { sessions, oauthClient: new FakeOAuthClient() },
  );
  const login = await app.inject({ url: '/api/auth/login?return_to=/runs' });
  assert.equal(login.statusCode, 302);
  const location = login.headers.location as string;
  const state = new URL(location).searchParams.get('state');
  assert.ok(state);

  const callback = await app.inject({
    url: `/api/auth/callback?code=c&state=${state}`,
  });
  assert.equal(callback.statusCode, 302);
  assert.equal(callback.headers.location, '/runs');
  const cookie = String(callback.headers['set-cookie']);
  assert.match(cookie, /atd_session=/);
  assert.match(cookie, /HttpOnly/);

  const me = await app.inject({
    url: '/api/auth/me',
    headers: { cookie },
  });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.name, '张三');
});

test('callback rejects a reused or missing state', async () => {
  const app = buildServer(
    loadConfig({
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
    }),
    { oauthClient: new FakeOAuthClient() },
  );
  const bad = await app.inject({
    url: '/api/auth/callback?code=c&state=missing',
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'invalid_state');
});

test('return_to rejects absolute and protocol-relative URLs', () => {
  assert.equal(safeReturnTo('https://evil.example'), '/');
  assert.equal(safeReturnTo('//evil.example'), '/');
  assert.equal(safeReturnTo('/runs?x=1'), '/runs?x=1');
});
