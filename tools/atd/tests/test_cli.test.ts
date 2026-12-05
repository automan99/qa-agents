import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runCli } from './helpers.js';

test('cli help lists build-traceability', async () => {
  const result = await runCli(['--help']);
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes('build-traceability'));
});

test('cli rejects unknown gate', async () => {
  const result = await runCli([
    'check-gate',
    '--gate',
    'G9',
    '--run-dir',
    '.',
  ]);
  assert.notEqual(result.status, 0);
});
