import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { ValueError } from '../common.js';
import { initRun } from '../init_run.js';
import { runCli, tempDir } from './helpers.js';

test('creates manifest with hashes', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD\nminimum 200', 'utf8');
  const run = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  assert.ok(readFileSync(join(run, 'run.json')));
  const manifest = readFileSync(join(run, 'inputs', 'manifest.json'), 'utf8');
  assert.ok(manifest.includes('prd.md'));
  assert.ok(manifest.includes('sha256'));
});

test('refuses to overwrite run', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, 'x', 'utf8');
  initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  assert.throws(
    () => initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]),
    (error: NodeJS.ErrnoException) => error.code === 'EEXIST',
  );
});

test('rejects absolute project id', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, 'x', 'utf8');
  assert.throws(() => initRun(join(dir.path, '.atd'), '/tmp/escape', 'RUN-1', [doc]));
});

test('rejects parent traversal run id', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, 'x', 'utf8');
  assert.throws(() => initRun(join(dir.path, '.atd'), 'P1', '../escape', [doc]));
});

test('change dag uses change phases', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, 'x', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-CHG', [doc], 'change');
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(run['dag'], 'change');
  assert.ok('C1' in (run['phases'] as Record<string, unknown>));
  assert.ok('C5B' in (run['phases'] as Record<string, unknown>));
  assert.ok(!('A1' in (run['phases'] as Record<string, unknown>)));
});

function corruptProjectConfig(root: string): string {
  const configPath = join(root, 'projects', 'P1', 'config.json');
  mkdirSync(join(root, 'projects', 'P1'), { recursive: true });
  writeFileSync(configPath, '{bad json', 'utf8');
  return configPath;
}

test('invalid hitl config leaves no run directory and can be retried', async (t) => {
  const dir = await tempDir(t);
  const root = join(dir.path, '.atd');
  const configPath = corruptProjectConfig(root);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');

  assert.throws(() => initRun(root, 'P1', 'RUN-1', [doc]), ValueError);
  assert.equal(existsSync(join(root, 'projects', 'P1', 'runs', 'RUN-1')), false);

  writeFileSync(configPath, JSON.stringify({ version: 1 }), 'utf8');
  const runDir = initRun(root, 'P1', 'RUN-1', [doc]);
  assert.ok(existsSync(join(runDir, 'run.json')));
});

test('init-run CLI reports config errors without a stack trace', async (t) => {
  const dir = await tempDir(t);
  const root = join(dir.path, '.atd');
  corruptProjectConfig(root);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');

  const result = await runCli([
    'init-run',
    '--root',
    root,
    '--project',
    'P1',
    '--run-id',
    'RUN-1',
    '--doc',
    doc,
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /config\.json/);
  assert.ok(!/\n\s+at /.test(result.stderr), result.stderr);
  assert.equal(existsSync(join(root, 'projects', 'P1', 'runs', 'RUN-1')), false);
});
