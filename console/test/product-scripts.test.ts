import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from '../src/errors.js';
import {
  findScriptForCase,
  listScripts,
  readScript,
} from '../src/product/scripts.js';
import { createProductFixture } from './product-fixtures.js';

function isInvalidPath(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.statusCode === 400 &&
    error.code === 'invalid_path'
  );
}

test('links scripts to cases by normalized filename and marks inferred', async () => {
  const fixture = await createProductFixture();
  const scripts = await listScripts(fixture.config, '交易/订单退款');
  const linked = scripts.find((item) => item.path.endsWith('test_TC_RF_001.py'));
  const unlinked = scripts.find((item) => item.path.endsWith('test_misc.py'));
  assert.deepEqual(linked?.linkedCaseIds, ['TC-RF-001']);
  assert.equal(linked?.inferred, true);
  assert.deepEqual(unlinked?.linkedCaseIds, []);
  assert.equal(scripts.length, 2);
});

test('findScriptForCase returns the inferred link or null', async () => {
  const fixture = await createProductFixture();
  const link = await findScriptForCase(
    fixture.config,
    '交易/订单退款',
    'TC-RF-001',
  );
  assert.deepEqual(link, {
    path: 'cases/交易/订单退款/test_TC_RF_001.py',
    inferred: true,
  });
  assert.equal(
    await findScriptForCase(fixture.config, '交易/订单退款', null),
    null,
  );
});

test('readScript rejects paths outside the requirement cases dir', async () => {
  const fixture = await createProductFixture();
  await assert.rejects(
    () =>
      readScript(
        fixture.config,
        '交易/订单退款',
        'specs/交易/订单退款/design.md',
      ),
    isInvalidPath,
  );
});

test('readScript flags binary and truncated files', async () => {
  const fixture = await createProductFixture();
  await writeFile(
    join(fixture.root, 'cases/交易/订单退款/test_big.py'),
    'x'.repeat(600 * 1024),
  );
  await writeFile(
    join(fixture.root, 'cases/交易/订单退款/test_bin.py'),
    Buffer.from([0, 1, 2]),
  );
  const big = await readScript(
    fixture.config,
    '交易/订单退款',
    'cases/交易/订单退款/test_big.py',
  );
  assert.equal(big.truncated, true);
  assert.equal(big.binary, false);
  assert.equal(typeof big.text, 'string');

  const bin = await readScript(
    fixture.config,
    '交易/订单退款',
    'cases/交易/订单退款/test_bin.py',
  );
  assert.equal(bin.binary, true);
  assert.equal(bin.text, null);
  assert.equal(bin.truncated, false);
  assert.deepEqual(bin.linkedCaseIds, []);
});

test('readScript rejects a directory named like a script', async () => {
  const fixture = await createProductFixture();
  await mkdir(join(fixture.root, 'cases/交易/订单退款/test_dir.py'), {
    recursive: true,
  });
  await assert.rejects(
    () =>
      readScript(
        fixture.config,
        '交易/订单退款',
        'cases/交易/订单退款/test_dir.py',
      ),
    isInvalidPath,
  );
});
