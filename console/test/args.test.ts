import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/args.js';

test('parses console CLI flags', () => {
  assert.deepEqual(parseArgs([]), { writeInstance: true });
  assert.deepEqual(
    parseArgs([
      '--root',
      '/tmp/atd',
      '--port',
      '0',
      '--token',
      't1',
      '--web-root',
      '/tmp/web',
      '--rules-root',
      '/tmp/rules',
      '--no-instance',
    ]),
    {
      root: '/tmp/atd',
      port: 0,
      token: 't1',
      webRoot: '/tmp/web',
      rulesRoot: '/tmp/rules',
      writeInstance: false,
    },
  );
  assert.deepEqual(
    parseArgs(['--product-dirs', 'case,spec,kw,res']).productDirs,
    { cases: 'case', specs: 'spec', keywords: 'kw', resources: 'res' },
  );
  assert.throws(
    () => parseArgs(['--product-dirs', 'a,b,c']),
    /invalid product dirs/,
  );
});

test('parses the host flag', () => {
  assert.deepEqual(parseArgs(['--host', '0.0.0.0']), {
    writeInstance: true,
    host: '0.0.0.0',
  });
});

test('rejects unknown flags and invalid ports', () => {
  assert.throws(() => parseArgs(['--nope']), /unknown argument/);
  assert.throws(() => parseArgs(['--port', 'abc']), /invalid port/);
  assert.throws(() => parseArgs(['--port']), /missing value/);
});
