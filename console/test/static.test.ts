import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

test('serves static assets, SPA fallback, and keeps API 404 JSON', async () => {
  const webRoot = await mkdtemp(join(tmpdir(), 'atd-web-'));
  await writeFile(
    join(webRoot, 'index.html'),
    '<!doctype html><html><body><div id="root">console</div></body></html>',
  );
  await mkdir(join(webRoot, 'assets'));
  await writeFile(join(webRoot, 'assets', 'app.js'), "console.log('app')\n");

  const app = buildServer(loadConfig({ token: TOKEN, webRoot }));
  try {
    const root = await app.inject({ url: '/' });
    assert.equal(root.statusCode, 200);
    assert.match(root.body, /id="root"/);

    const asset = await app.inject({ url: '/assets/app.js' });
    assert.equal(asset.statusCode, 200);
    assert.match(asset.body, /console\.log/);

    const spa = await app.inject({ url: '/runs/P1/RUN-1' });
    assert.equal(spa.statusCode, 200);
    assert.match(spa.body, /id="root"/);

    const api = await app.inject({
      url: '/api/nope',
      headers: { 'x-atd-token': TOKEN },
    });
    assert.equal(api.statusCode, 404);
    assert.deepEqual(api.json(), {
      error: 'not_found',
      message: 'route not found',
    });
  } finally {
    await app.close();
  }
});
