import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeProductRelative,
  resolveProductFile,
  safeProductPath,
} from '../src/product/paths.js';
import { walkFiles } from '../src/product/walk.js';
import { HttpError } from '../src/errors.js';

function isInvalidPath(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.statusCode === 400 &&
    error.code === 'invalid_path'
  );
}

test('normalizes separators and rejects escapes', () => {
  assert.equal(
    normalizeProductRelative('cases\\交易/订单退款//a.yaml'),
    'cases/交易/订单退款/a.yaml',
  );
  assert.equal(
    safeProductPath('/tmp/product', 'cases/a.yaml'),
    '/tmp/product/cases/a.yaml',
  );
  assert.throws(() => normalizeProductRelative('../etc/passwd'), isInvalidPath);
  assert.throws(() => normalizeProductRelative('/etc/passwd'), isInvalidPath);
  assert.throws(
    () => normalizeProductRelative('cases/../../etc/passwd'),
    isInvalidPath,
  );
  assert.throws(
    () => normalizeProductRelative('C:\\Windows\\win.ini'),
    isInvalidPath,
  );
});

test('resolveProductFile rejects symlinks that leave the product root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-paths-'));
  await mkdir(join(root, 'cases'), { recursive: true });
  const outside = await mkdtemp(join(tmpdir(), 'atd-product-outside-'));
  await writeFile(join(outside, 'secret.txt'), 'secret');
  await symlink(join(outside, 'secret.txt'), join(root, 'cases', 'link.txt'));
  await assert.rejects(
    () => resolveProductFile(root, 'cases/link.txt'),
    isInvalidPath,
  );
});

test('resolveProductFile reports a missing file as 404', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-missing-'));
  await assert.rejects(
    () => resolveProductFile(root, 'cases/missing.yaml'),
    /file not found/,
  );
});

test('walkFiles returns product-relative POSIX paths and skips hidden dirs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-walk-'));
  await mkdir(join(root, 'cases', 'a', 'deep'), { recursive: true });
  await mkdir(join(root, 'cases', '.hidden'), { recursive: true });
  await writeFile(join(root, 'cases', 'a', 'one.yaml'), '- case_code: TC-1\n');
  await writeFile(
    join(root, 'cases', 'a', 'deep', 'two.yaml'),
    '- case_code: TC-2\n',
  );
  await writeFile(
    join(root, 'cases', '.hidden', 'x.yaml'),
    '- case_code: TC-3\n',
  );
  await writeFile(join(root, 'cases', 'a', 'notes.txt'), 'ignored');

  const files = await walkFiles(root, 'cases', { extensions: ['.yaml'] });
  assert.deepEqual(
    files.map((file) => file.path),
    ['cases/a/deep/two.yaml', 'cases/a/one.yaml'],
  );
  assert.equal(files[0].size, 18);
  assert.match(files[0].modifiedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(await walkFiles(root, 'missing'), []);
});
