import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readInstanceFile,
  removeInstanceFile,
  writeInstanceFile,
} from '../src/instance.js';

test('writes a 0600 instance file and reads it back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-instance-'));
  const info = {
    port: 5174,
    token: 'secret-token',
    pid: 1234,
    started_at: '2026-12-05T00:00:00Z',
  };
  await writeInstanceFile(root, info);
  const path = join(root, 'console.json');
  const mode = (await stat(path)).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.deepEqual(await readInstanceFile(root), info);
  assert.match(await readFile(path, 'utf8'), /secret-token/);
});

test('malformed instance files read as null', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-instance-'));
  await writeFile(join(root, 'console.json'), '{bad');
  assert.equal(await readInstanceFile(root), null);
});

test('removal only happens for the matching pid', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-instance-'));
  const info = {
    port: 5174,
    token: 't',
    pid: 1234,
    started_at: '2026-12-05T00:00:00Z',
  };
  await writeInstanceFile(root, info);
  await removeInstanceFile(root, 9999);
  assert.deepEqual(await readInstanceFile(root), info);
  await removeInstanceFile(root, 1234);
  assert.equal(await readInstanceFile(root), null);
});
