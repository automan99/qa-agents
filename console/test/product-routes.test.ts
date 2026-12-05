import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createProductFixture } from './product-fixtures.js';
import { TOKEN } from './helpers.js';

const auth = { 'x-atd-token': TOKEN };

test('product routes require the token', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);
  const response = await app.inject({ url: '/api/product/overview' });
  assert.equal(response.statusCode, 401);
  await app.close();
});

test('overview, requirement and case endpoints return product data', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);

  const overview = await app.inject({
    url: '/api/product/overview',
    headers: auth,
  });
  assert.equal(overview.statusCode, 200);
  assert.equal(overview.json().branch, 'main');
  assert.equal(overview.json().requirements.length, 2);

  const requirement = await app.inject({
    url: `/api/product/requirement?path=${encodeURIComponent('交易/订单退款')}`,
    headers: auth,
  });
  assert.equal(requirement.statusCode, 200);
  assert.equal(requirement.json().id, '交易/订单退款');
  assert.equal(requirement.json().designFiles.length, 1);

  const caseDetail = await app.inject({
    url:
      '/api/product/case?requirement=' +
      encodeURIComponent('交易/订单退款') +
      '&file=' +
      encodeURIComponent('cases/交易/订单退款/cases.yaml') +
      '&id=' +
      encodeURIComponent('TC-RF-001'),
    headers: auth,
  });
  assert.equal(caseDetail.statusCode, 200);
  assert.equal(
    caseDetail.json().script.path,
    'cases/交易/订单退款/test_TC_RF_001.py',
  );

  await app.close();
});

test('script and file endpoints return previews', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);

  const script = await app.inject({
    url:
      '/api/product/script?requirement=' +
      encodeURIComponent('交易/订单退款') +
      '&file=' +
      encodeURIComponent('cases/交易/订单退款/test_TC_RF_001.py'),
    headers: auth,
  });
  assert.equal(script.statusCode, 200);
  assert.match(script.json().text, /def test_refund/);
  assert.deepEqual(script.json().linkedCaseIds, ['TC-RF-001']);

  const file = await app.inject({
    url:
      '/api/product/file?kind=design&path=' +
      encodeURIComponent('specs/交易/订单退款/design.md'),
    headers: auth,
  });
  assert.equal(file.statusCode, 200);
  assert.match(file.json().text, /退款设计/);

  await app.close();
});

test('cases endpoint lists all cases or one requirement', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);

  const all = await app.inject({
    url: '/api/product/cases',
    headers: auth,
  });
  assert.equal(all.statusCode, 200);
  assert.equal(all.json().items.length, 2);

  const one = await app.inject({
    url: `/api/product/cases?requirement=${encodeURIComponent('交易/订单退款')}`,
    headers: auth,
  });
  assert.equal(one.statusCode, 200);
  assert.equal(one.json().items.length, 1);

  await app.close();
});

test('traversal and kind/path mismatch are rejected', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);

  const traversal = await app.inject({
    url: `/api/product/requirement?path=${encodeURIComponent('../etc/passwd')}`,
    headers: auth,
  });
  assert.equal(traversal.statusCode, 400);
  assert.equal(traversal.json().error, 'invalid_path');

  const encodedTraversal = await app.inject({
    url: '/api/product/requirement?path=cases/%2e%2e/%2e%2e/etc/passwd',
    headers: auth,
  });
  assert.equal(encodedTraversal.statusCode, 400);

  const mismatch = await app.inject({
    url: `/api/product/file?kind=design&path=${encodeURIComponent('cases/交易/订单退款/cases.yaml')}`,
    headers: auth,
  });
  assert.equal(mismatch.statusCode, 400);

  const directory = await app.inject({
    url: `/api/product/file?kind=design&path=${encodeURIComponent('specs')}`,
    headers: auth,
  });
  assert.equal(directory.statusCode, 400);

  await app.close();
});

test('missing query params and unknown cases are rejected', async () => {
  const fixture = await createProductFixture();
  const app = buildServer(fixture.config);

  const missing = await app.inject({
    url: '/api/product/case?requirement=',
    headers: auth,
  });
  assert.equal(missing.statusCode, 400);

  const unknown = await app.inject({
    url:
      '/api/product/case?requirement=' +
      encodeURIComponent('交易/订单退款') +
      '&file=' +
      encodeURIComponent('cases/交易/订单退款/cases.yaml') +
      '&id=' +
      encodeURIComponent('TC-NOPE'),
    headers: auth,
  });
  assert.equal(unknown.statusCode, 404);

  await app.close();
});

test('empty product root returns an empty overview', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-empty-routes-'));
  const config = loadConfig({
    productRoot: root,
    root: join(root, '.atd'),
    token: TOKEN,
  });
  const app = buildServer(config);
  const response = await app.inject({
    url: '/api/product/overview',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().requirements, []);
  assert.ok(response.json().warnings.length > 0);
  await app.close();
});
