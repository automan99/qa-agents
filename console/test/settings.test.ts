import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { HttpError } from '../src/errors.js';
import { TOKEN } from './helpers.js';

test('settings excludes the token and reports it as set', async () => {
  const config = loadConfig({ token: TOKEN });
  const app = buildServer(config);
  const auth = { 'x-atd-token': TOKEN };
  const response = await app.inject({ url: '/api/settings', headers: auth });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.pluginRoot, config.pluginRoot);
  assert.equal(body.productRoot, config.productRoot);
  assert.deepEqual(body.productDirs, config.productDirs);
  assert.equal(body.rulesRoot, config.rulesRoot);
  assert.equal(body.rulesOverlay, config.rulesOverlay);
  assert.equal(body.tokenSet, true);
  assert.ok(Array.isArray(body.allowedRoots));
  assert.equal(body.nodeBin, process.execPath);
  assert.ok(!JSON.stringify(body).includes(TOKEN));
  await app.close();
});

test('unknown routes and errors use the JSON error shape', async () => {
  const app = buildServer(loadConfig({ token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  app.get('/api/boom', async () => {
    throw new HttpError(400, 'bad_input', 'x');
  });

  const missing = await app.inject({ url: '/api/nope', headers: auth });
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(missing.json(), {
    error: 'not_found',
    message: 'route not found',
  });

  const boom = await app.inject({ url: '/api/boom', headers: auth });
  assert.equal(boom.statusCode, 400);
  assert.deepEqual(boom.json(), { error: 'bad_input', message: 'x' });

  const malformed = await app.inject({
    method: 'POST',
    url: '/api/rules',
    headers: { ...auth, 'content-type': 'application/json' },
    payload: '{"bad"',
  });
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.json().error, 'invalid_request');
  await app.close();
});
