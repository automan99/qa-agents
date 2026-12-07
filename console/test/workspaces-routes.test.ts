import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<{
  base: string;
  alpha: string;
  beta: string;
  app: ReturnType<typeof buildServer>;
}> {
  const base = await mkdtemp(join(tmpdir(), 'atd-workspace-routes-'));
  const alpha = join(base, 'alpha');
  const beta = join(base, 'beta');
  await mkdir(alpha);
  await mkdir(beta);
  const config = loadConfig({
    productRoot: alpha,
    root: join(alpha, '.atd'),
    token: TOKEN,
  });
  return { base, alpha, beta, app: buildServer(config) };
}

const auth = { 'x-atd-token': TOKEN };

test('workspace routes require the token and seed the launch workspace', async () => {
  const { alpha, app } = await fixture();

  const unauthorized = await app.inject({ url: '/api/workspaces' });
  assert.equal(unauthorized.statusCode, 401);

  const response = await app.inject({
    url: '/api/workspaces',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.activeId, alpha);
  assert.deepEqual(
    body.items.map((item: { name: string; active: boolean }) => [
      item.name,
      item.active,
    ]),
    [['alpha', true]],
  );

  await app.close();
});

test('adding and activating a workspace re-scopes the console', async () => {
  const { alpha, beta, app } = await fixture();

  const added = await app.inject({
    method: 'POST',
    url: '/api/workspaces',
    headers: auth,
    payload: { path: beta },
  });
  assert.equal(added.statusCode, 200);
  assert.equal(added.json().activeId, beta);

  const settings = await app.inject({
    url: '/api/settings',
    headers: auth,
  });
  assert.equal(settings.statusCode, 200);
  assert.equal(settings.json().productRoot, beta);
  assert.equal(settings.json().root, join(beta, '.atd'));
  assert.equal(settings.json().rulesOverlay, join(beta, 'rules'));

  const workbench = await app.inject({
    url: '/api/workbench',
    headers: auth,
  });
  assert.equal(workbench.statusCode, 200);

  const activated = await app.inject({
    method: 'PUT',
    url: '/api/workspaces/active',
    headers: auth,
    payload: { id: alpha },
  });
  assert.equal(activated.statusCode, 200);
  assert.equal(activated.json().activeId, alpha);

  await app.close();
});

test('workspace writes reject missing tokens, bad content types, and bad bodies', async () => {
  const { base, app } = await fixture();

  const unauthorized = await app.inject({
    method: 'POST',
    url: '/api/workspaces',
    payload: { path: base },
  });
  assert.equal(unauthorized.statusCode, 401);

  const wrongType = await app.inject({
    method: 'POST',
    url: '/api/workspaces',
    headers: { ...auth, 'content-type': 'text/plain' },
    payload: 'x',
  });
  assert.equal(wrongType.statusCode, 415);

  const missingPath = await app.inject({
    method: 'POST',
    url: '/api/workspaces',
    headers: auth,
    payload: {},
  });
  assert.equal(missingPath.statusCode, 400);

  const missingId = await app.inject({
    method: 'PUT',
    url: '/api/workspaces/active',
    headers: auth,
    payload: {},
  });
  assert.equal(missingId.statusCode, 400);

  await app.close();
});

test('browses directories without listing files', async () => {
  const { base, app } = await fixture();
  const file = join(base, 'notes.txt');
  await writeFile(file, 'x');

  const listed = await app.inject({
    url: `/api/fs/dirs?path=${encodeURIComponent(base)}`,
    headers: auth,
  });
  assert.equal(listed.statusCode, 200);
  const body = listed.json();
  assert.equal(body.path, base);
  assert.equal(body.parent, dirname(base));
  assert.deepEqual(
    body.entries.map((entry: { name: string }) => entry.name),
    ['alpha', 'beta'],
  );

  const home = await app.inject({ url: '/api/fs/dirs', headers: auth });
  assert.equal(home.statusCode, 200);
  assert.ok(home.json().path.startsWith('/'));
  assert.ok(Array.isArray(home.json().entries));

  const relative = await app.inject({
    url: '/api/fs/dirs?path=relative',
    headers: auth,
  });
  assert.equal(relative.statusCode, 400);

  const missing = await app.inject({
    url: `/api/fs/dirs?path=${encodeURIComponent(join(base, 'missing'))}`,
    headers: auth,
  });
  assert.equal(missing.statusCode, 404);

  const notDir = await app.inject({
    url: `/api/fs/dirs?path=${encodeURIComponent(file)}`,
    headers: auth,
  });
  assert.equal(notDir.statusCode, 400);

  await app.close();
});

test('lists symlinked directories and skips broken links', async () => {
  const { base, alpha, app } = await fixture();
  await symlink(alpha, join(base, 'linked-alpha'));
  await symlink(join(base, 'missing-target'), join(base, 'broken'));

  const response = await app.inject({
    url: `/api/fs/dirs?path=${encodeURIComponent(base)}`,
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(
    response.json().entries.map((entry: { name: string }) => entry.name),
    ['alpha', 'beta', 'linked-alpha'],
  );

  await app.close();
});
