import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { readEvents } from '../audit.js';
import { loadModuleProgress, updateModule } from '../progress.js';
import { tempDir } from './helpers.js';

test('update module records lifecycle', async (t) => {
  const dir = await tempDir(t);
  const runDir = dir.path;
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  updateModule(runDir, 'A6', 'order', 'running');
  updateModule(runDir, 'A6', 'order', 'passed');
  const data = loadModuleProgress(runDir);
  const order = data.modules['order'] as Record<string, unknown>;
  assert.equal(order['status'], 'passed');
  assert.ok('started_at' in order);
  assert.ok('finished_at' in order);
  assert.deepEqual(
    readEvents(runDir).map((event) => event['event']),
    ['module_started', 'module_finished'],
  );
});

test('missing progress file returns empty', async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual(loadModuleProgress(dir.path), { modules: {} });
});
