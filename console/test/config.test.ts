import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, parseProductDirs, resolveAuthConfig } from '../src/config.js';
import { repoRoot, TOKEN } from './helpers.js';

const OAUTH_ENV = {
  ATD_TP_OAUTH_AUTHORIZE_URL: 'https://tp.example.com/oauth/authorize',
  ATD_TP_OAUTH_TOKEN_URL: 'https://tp.example.com/oauth/token',
  ATD_TP_OAUTH_USERINFO_URL: 'https://tp.example.com/oauth/userinfo',
  ATD_TP_OAUTH_CLIENT_ID: 'atd-console',
  ATD_TP_OAUTH_CLIENT_SECRET: 'secret',
  ATD_CONSOLE_PUBLIC_URL: 'https://atd.example.com',
};

test('partial TP OAuth env is rejected', () => {
  assert.throws(
    () => resolveAuthConfig({ ATD_TP_OAUTH_AUTHORIZE_URL: 'https://tp/auth' }),
    /OAuth 配置不完整/,
  );
});

test('full TP OAuth env selects oauth mode', () => {
  const auth = resolveAuthConfig(OAUTH_ENV);
  assert.equal(auth.mode, 'oauth');
  assert.equal(auth.oauth?.clientId, 'atd-console');
  assert.equal(auth.publicUrl, 'https://atd.example.com');
  assert.equal(auth.trustProxy, false);
});

test('loadConfig defaults', () => {
  const c = loadConfig({ token: TOKEN });
  assert.equal(c.pluginRoot, repoRoot);
  assert.equal(c.productRoot, repoRoot);
  assert.equal(c.root, repoRoot + '/.atd');
  assert.deepEqual(c.productDirs, {
    cases: 'cases',
    specs: 'specs',
    keywords: 'keywords',
    resources: 'resources',
  });
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 5174);
  assert.equal(c.nodeBin, process.execPath);
});

test('loadConfig derives productRoot from the .atd root', () => {
  const c = loadConfig({ root: '/tmp/product/.atd', token: TOKEN });
  assert.equal(c.pluginRoot, repoRoot);
  assert.equal(c.productRoot, '/tmp/product');
  assert.equal(c.rulesRoot, repoRoot + '/rules');
  assert.equal(c.rulesOverlay, '/tmp/product/rules');
});

test('loadConfig accepts explicit roots and partial product dirs', () => {
  const c = loadConfig({
    pluginRoot: '/opt/plugin',
    productRoot: '/tmp/product',
    productDirs: { cases: 'case', specs: 'spec' },
    token: TOKEN,
  });
  assert.equal(c.pluginRoot, '/opt/plugin');
  assert.equal(c.productRoot, '/tmp/product');
  assert.equal(c.root, '/tmp/product/.atd');
  assert.deepEqual(c.productDirs, {
    cases: 'case',
    specs: 'spec',
    keywords: 'keywords',
    resources: 'resources',
  });
  assert.equal(c.webRoot, '/opt/plugin/console/web/dist');
});

test('parseProductDirs rejects path separators and wrong arity', () => {
  assert.deepEqual(parseProductDirs('case,spec,kw,res'), {
    cases: 'case',
    specs: 'spec',
    keywords: 'kw',
    resources: 'res',
  });
  assert.throws(() => parseProductDirs('a,b,c'), /invalid product dirs/);
  assert.throws(() => parseProductDirs('a,b,c,d/e'), /invalid product dirs/);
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
