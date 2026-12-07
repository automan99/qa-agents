import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { SessionStore, serializeSessionCookie } from '../src/sessions.js';
import { TOKEN } from './helpers.js';

test('oauth mode requires a session cookie and ignores x-atd-token', async () => {
  const sessions = new SessionStore();
  const config = loadConfig({
    token: TOKEN,
    authMode: 'oauth',
    publicUrl: 'https://atd.example.com',
  });
  const app = buildServer(config, { sessions });
  app.get('/api/protected', async () => ({ ok: true }));

  assert.equal((await app.inject({ url: '/api/protected' })).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        url: '/api/protected',
        headers: { 'x-atd-token': TOKEN },
      })
    ).statusCode,
    401,
  );

  const { id } = sessions.create({ id: 'tp-1', name: '张三', email: null });
  const ok = await app.inject({
    url: '/api/protected',
    headers: { cookie: serializeSessionCookie(id, { secure: false }) },
  });
  assert.equal(ok.statusCode, 200);
  await app.close();
});

test('session expires after the idle window', () => {
  let now = 1_000;
  const sessions = new SessionStore({ now: () => now, idleMs: 10 });
  const { id } = sessions.create({ id: 'tp-1', name: '张三', email: null });
  assert.ok(sessions.get(id));
  now += 11;
  assert.equal(sessions.get(id), null);
});

test('health is public, api requires token', async () => {
  const app = buildServer(loadConfig({ token: TOKEN }));
  app.get('/api/protected', async () => ({ ok: true }));
  await app.ready();
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/protected' })).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        url: '/api/protected',
        headers: { 'x-atd-token': TOKEN },
      })
    ).statusCode,
    200,
  );
  await app.close();
});
