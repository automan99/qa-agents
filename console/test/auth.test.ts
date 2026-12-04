import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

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
