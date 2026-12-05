import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from '../src/errors.js';
import {
  listDesignFiles,
  listKeywordFiles,
  listResourceFiles,
  readProductFile,
} from '../src/product/files.js';
import { createProductFixture } from './product-fixtures.js';

function isInvalidPath(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.statusCode === 400 &&
    error.code === 'invalid_path'
  );
}

test('lists design files and reads text', async () => {
  const fixture = await createProductFixture();
  const files = await listDesignFiles(fixture.config, '交易/订单退款');
  assert.ok(
    files.some((file) => file.path === 'specs/交易/订单退款/design.md'),
  );
  const view = await readProductFile(
    fixture.config,
    'design',
    'specs/交易/订单退款/design.md',
  );
  assert.equal(view.kind, 'design');
  assert.match(view.text ?? '', /退款设计/);
  assert.equal(view.binary, false);
  assert.equal(view.truncated, false);
});

test('lists keyword and resource files', async () => {
  const fixture = await createProductFixture();
  assert.deepEqual(
    (await listKeywordFiles(fixture.config)).map((file) => file.path),
    ['keywords/order.py'],
  );
  assert.deepEqual(
    (await listResourceFiles(fixture.config)).map((file) => file.path),
    ['resources/data.json'],
  );
});

test('rejects kind/path mismatch', async () => {
  const fixture = await createProductFixture();
  await assert.rejects(
    () =>
      readProductFile(
        fixture.config,
        'design',
        'cases/交易/订单退款/cases.yaml',
      ),
    isInvalidPath,
  );
});

test('flags binary and truncated previews, and reports missing files', async () => {
  const fixture = await createProductFixture();
  await writeFile(
    join(fixture.root, 'resources/blob.bin'),
    Buffer.from([0, 1, 2]),
  );
  await writeFile(
    join(fixture.root, 'specs/交易/订单退款/big.md'),
    'x'.repeat(600 * 1024),
  );

  const binary = await readProductFile(
    fixture.config,
    'resource',
    'resources/blob.bin',
  );
  assert.equal(binary.binary, true);
  assert.equal(binary.text, null);

  const truncated = await readProductFile(
    fixture.config,
    'design',
    'specs/交易/订单退款/big.md',
  );
  assert.equal(truncated.truncated, true);

  await assert.rejects(
    () =>
      readProductFile(
        fixture.config,
        'design',
        'specs/交易/订单退款/missing.md',
      ),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 404 &&
      error.code === 'not_found',
  );
});

test('rejects a directory as the file path', async () => {
  const fixture = await createProductFixture();
  await assert.rejects(
    () => readProductFile(fixture.config, 'design', 'specs'),
    isInvalidPath,
  );
  await assert.rejects(
    () => readProductFile(fixture.config, 'design', 'specs/交易'),
    isInvalidPath,
  );
});
