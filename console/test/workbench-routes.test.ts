import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

test('workbench route requires the token and returns an empty view', async () => {
  const productRoot = await mkdtemp(join(tmpdir(), 'atd-workbench-routes-'));
  const config = loadConfig({
    root: join(productRoot, '.atd'),
    productRoot,
    token: TOKEN,
  });
  const app = buildServer(config);

  const unauthorized = await app.inject({ url: '/api/workbench' });
  assert.equal(unauthorized.statusCode, 401);

  const response = await app.inject({
    url: '/api/workbench',
    headers: { 'x-atd-token': TOKEN },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(body.inbox, []);
  assert.deepEqual(body.running, []);
  assert.deepEqual(body.completed, []);
  assert.ok(Array.isArray(body.warnings));

  await app.close();
});
