import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig } from '../src/config.js';
import { isRunDirAllowed } from '../src/waiverAccess.js';
import { WorkspaceManager } from '../src/workspaces.js';
import { TOKEN } from './helpers.js';

test('accepts a run under a workspace root and rejects outside', async (t) => {
  const productRoot = await mkdtemp(join(tmpdir(), 'atd-waiver-access-'));
  t.after(() => rm(productRoot, { recursive: true, force: true }));
  const runDir = join(productRoot, '.atd', 'p', 'r');
  await mkdir(runDir, { recursive: true });

  assert.equal(await isRunDirAllowed(runDir, [productRoot]), true);
  assert.equal(
    await isRunDirAllowed('/tmp/other/.atd/p/r', [productRoot]),
    false,
  );
});

test('WorkspaceManager exposes the launch product root', async (t) => {
  const productRoot = await mkdtemp(join(tmpdir(), 'atd-waiver-ws-'));
  t.after(() => rm(productRoot, { recursive: true, force: true }));
  const manager = new WorkspaceManager(
    loadConfig({ root: join(productRoot, '.atd'), token: TOKEN }),
    { storePath: null },
  );
  const roots = await manager.productRoots();
  assert.ok(roots.includes(productRoot));
});
