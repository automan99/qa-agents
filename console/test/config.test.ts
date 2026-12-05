import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { repoRoot, TOKEN } from './helpers.js';

test('loadConfig defaults', () => {
  const c = loadConfig({ token: TOKEN });
  assert.equal(c.repoRoot, repoRoot);
  assert.equal(c.root, repoRoot + '/.atd');
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 5174);
  assert.equal(c.nodeBin, process.execPath);
});

test('loadConfig allows overrides', () => {
  const c = loadConfig({ root: '/tmp/x', port: 6000, token: TOKEN });
  assert.equal(c.root, '/tmp/x');
  assert.equal(c.port, 6000);
});

test('loadConfig derives the writable rules overlay beside the run root', () => {
  const c = loadConfig({ root: '/tmp/project/.atd', token: TOKEN });
  assert.equal(c.rulesRoot, repoRoot + '/rules');
  assert.equal(c.rulesOverlay, '/tmp/project/rules');
});

test('loadConfig accepts an explicit rules overlay', () => {
  const c = loadConfig({ token: TOKEN, rulesOverlay: '/tmp/custom-rules' });
  assert.equal(c.rulesOverlay, '/tmp/custom-rules');
});
