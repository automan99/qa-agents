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

test('cli subcommand errors report subcommand usage', async () => {
  const unknown = await runCli([
    'approve-waiver',
    '--run-dir',
    '.',
    '--input',
    'x',
    '--bogus',
  ]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /^usage: atd approve-waiver /);
  assert.match(
    unknown.stderr,
    /atd approve-waiver: error: unrecognized arguments: --bogus/,
  );

  const positional = await runCli([
    'approve-waiver',
    '--run-dir',
    '.',
    '--input',
    'x',
    'stray',
  ]);
  assert.equal(positional.status, 2);
  assert.match(positional.stderr, /^usage: atd approve-waiver /);
  assert.match(
    positional.stderr,
    /atd approve-waiver: error: unrecognized arguments: stray/,
  );
});
