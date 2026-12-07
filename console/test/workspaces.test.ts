import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { WorkspaceManager } from '../src/workspaces.js';
import { HttpError } from '../src/errors.js';
import { TOKEN } from './helpers.js';

async function tempProduct(): Promise<string> {
  const base = await mkdtemp(join(tmpdir(), 'atd-workspaces-'));
  const productRoot = join(base, 'alpha');
  await mkdir(productRoot);
  return productRoot;
}

test('seeds the launch workspace and names it after the directory', async () => {
  const productRoot = await tempProduct();
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, { storePath: null });

  const view = await manager.list();

  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].name, 'alpha');
  assert.equal(view.items[0].productRoot, productRoot);
  assert.equal(view.items[0].active, true);
  assert.equal(view.activeId, view.items[0].id);
});

test('adds a workspace, activates it, and re-scopes the config', async () => {
  const productRoot = await tempProduct();
  const beta = join(dirname(productRoot), 'beta');
  await mkdir(beta);
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, { storePath: null });

  const view = await manager.add(beta);

  assert.deepEqual(
    view.items.map((item) => item.name),
    ['alpha', 'beta'],
  );
  assert.equal(view.activeId, beta);
  assert.equal(view.items[1].active, true);
  assert.equal(config.productRoot, beta);
  assert.equal(config.root, join(beta, '.atd'));
  assert.equal(config.rulesOverlay, join(beta, 'rules'));

  const restored = await manager.activate(productRoot);
  assert.equal(restored.activeId, productRoot);
  assert.equal(config.productRoot, productRoot);
  assert.equal(config.root, join(productRoot, '.atd'));
});

test('persists the list but re-activates the launch workspace on restart', async () => {
  const productRoot = await tempProduct();
  const base = dirname(productRoot);
  const beta = join(base, 'beta');
  await mkdir(beta);
  const storePath = join(base, 'workspaces.json');
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, { storePath });
  await manager.add(beta);

  const stored = JSON.parse(await readFile(storePath, 'utf8')) as {
    activeId: string;
    items: Array<{ name: string }>;
  };
  assert.equal(stored.activeId, beta);
  assert.deepEqual(
    stored.items.map((item) => item.name),
    ['alpha', 'beta'],
  );

  const restartedConfig = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    token: TOKEN,
  });
  const restarted = new WorkspaceManager(restartedConfig, { storePath });
  const view = await restarted.list();

  assert.deepEqual(
    view.items.map((item) => item.name),
    ['alpha', 'beta'],
  );
  assert.equal(view.activeId, productRoot);
  assert.equal(restartedConfig.productRoot, productRoot);
});

test('treats a selected .atd directory as the parent product root', async () => {
  const productRoot = await tempProduct();
  await mkdir(join(productRoot, '.atd'));
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, { storePath: null });

  const view = await manager.add(join(productRoot, '.atd'));

  assert.equal(view.items.length, 1);
  assert.equal(view.activeId, productRoot);
  assert.equal(view.items[0].name, 'alpha');
});

test('activates an existing workspace when the same path is added twice', async () => {
  const productRoot = await tempProduct();
  const beta = join(dirname(productRoot), 'beta');
  await mkdir(beta);
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, { storePath: null });

  await manager.add(beta);
  const view = await manager.add(beta);

  assert.equal(view.items.length, 2);
  assert.equal(view.activeId, beta);
});

test('keeps the launch rules overlay until a workspace switch', async () => {
  const productRoot = await tempProduct();
  const beta = join(dirname(productRoot), 'beta');
  await mkdir(beta);
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    rulesOverlay: '/opt/rules',
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, { storePath: null });

  await manager.list();
  assert.equal(config.rulesOverlay, '/opt/rules');

  await manager.add(beta);
  assert.equal(config.rulesOverlay, join(beta, 'rules'));
});

test('keeps an explicit rules overlay override when switching', async () => {
  const productRoot = await tempProduct();
  const beta = join(dirname(productRoot), 'beta');
  await mkdir(beta);
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    rulesOverlay: '/opt/rules',
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, {
    storePath: null,
    rulesOverlayOverride: '/opt/rules',
  });

  await manager.add(beta);
  assert.equal(config.rulesOverlay, '/opt/rules');
});

test('rejects missing, non-directory, and relative workspace paths', async () => {
  const productRoot = await tempProduct();
  const base = dirname(productRoot);
  const file = join(base, 'not-a-dir.txt');
  await writeFile(file, 'x');
  const config = loadConfig({
    productRoot,
    root: join(productRoot, '.atd'),
    token: TOKEN,
  });
  const manager = new WorkspaceManager(config, { storePath: null });

  await assert.rejects(manager.add('relative/path'), (error: unknown) => {
    return error instanceof HttpError && error.statusCode === 400;
  });
  await assert.rejects(manager.add(file), (error: unknown) => {
    return error instanceof HttpError && error.statusCode === 400;
  });
  await assert.rejects(
    manager.add(join(base, 'missing')),
    (error: unknown) => {
      return error instanceof HttpError && error.statusCode === 404;
    },
  );
  await assert.rejects(manager.activate(join(base, 'missing')), (error: unknown) => {
    return error instanceof HttpError && error.statusCode === 404;
  });
});
