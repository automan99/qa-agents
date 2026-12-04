import test from 'node:test';
import assert from 'node:assert/strict';
import { assertId, safeJoin } from '../src/paths.js';
import { HttpError } from '../src/errors.js';

test('assertId accepts safe ids', () => {
  assert.equal(assertId('RUN-1', 'run'), 'RUN-1');
  assert.equal(assertId('a.b_c-d', 'id'), 'a.b_c-d');
});

test('assertId rejects traversal, absolute paths, and empty ids', () => {
  for (const bad of ['..', '/abs', '', 'a/../b', 'a/b']) {
    assert.throws(
      () => assertId(bad, 'id'),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 400,
    );
  }
});

test('safeJoin stays inside the root', () => {
  assert.equal(safeJoin('/tmp/root', 'a', 'b'), '/tmp/root/a/b');
  assert.throws(
    () => safeJoin('/tmp/root', '..'),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 400,
  );
});
