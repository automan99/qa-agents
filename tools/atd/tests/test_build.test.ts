import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath, runScript, tempDir } from './helpers.js';

async function build(target: string, t: { after: (fn: () => void | Promise<void>) => void }) {
  const tmp = await tempDir(t);
  const out = join(tmp.path, 'dist');
  const result = await runScript('build.mjs', [
    '--target',
    target,
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return out;
}

test('build generates claude-code plugin', async (t) => {
  const out = await build('claude-code', t);
  const plugin = join(out, 'claude-code', '.claude-plugin', 'plugin.json');
  assert.ok(existsSync(plugin));
  const manifest = JSON.parse(readFileSync(plugin, 'utf8'));
  assert.equal(manifest['name'], 'atd-test-design');
  const root = join(out, 'claude-code');
  assert.ok(existsSync(join(root, 'agents', 'requirement-analyzer.md')));
  assert.ok(existsSync(join(root, 'commands', 'design.md')));
  assert.ok(existsSync(join(root, 'commands', 'console.md')));
  assert.ok(existsSync(join(root, 'console', 'main.js')));
  assert.ok(existsSync(join(root, 'console', 'web', 'dist', 'index.html')));
  const hooks = join(root, 'hooks', 'hooks.json');
  assert.ok(existsSync(hooks));
  const payload = JSON.parse(readFileSync(hooks, 'utf8'));
  assert.ok('PreToolUse' in payload['hooks']);
});

test('agent tool allowlists', async (t) => {
  const out = await build('claude-code', t);
  const root = join(out, 'claude-code', 'agents');
  const reviewer = readFileSync(join(root, 'independent-reviewer.md'), 'utf8');
  assert.ok(reviewer.includes('tools: Read, Write\n'));
  const retriever = readFileSync(join(root, 'experience-retriever.md'), 'utf8');
  assert.ok(retriever.includes('Grep'));
  assert.ok(retriever.includes('Glob'));
});

test('build includes coverage catalog', async (t) => {
  const out = await build('claude-code', t);
  assert.ok(existsSync(join(out, 'claude-code', 'coverage', 'catalog.yaml')));
});

test('build all creates dsh skeleton', async (t) => {
  const out = await build('all', t);
  const dsh = join(out, 'dsh');
  for (const relative of [
    'README.md',
    'OPEN-QUESTIONS.md',
    'package.json',
    'index.js',
    'cordis.patch.yml',
    join('lib', 'hooks.js'),
    join('console', 'main.js'),
    join('console', 'web', 'dist', 'index.html'),
  ]) {
    assert.ok(existsSync(join(dsh, relative)), relative);
  }
  const pkg = JSON.parse(readFileSync(join(dsh, 'package.json'), 'utf8'));
  assert.ok(pkg['files'].includes('console'));
});

test('packaged tool plane ships the Node CLI bundle', async (t) => {
  const out = await build('claude-code', t);
  const cli = join(out, 'claude-code', 'tools', 'atd', 'cli.js');
  assert.ok(existsSync(cli));
  assert.ok(!existsSync(join(out, 'claude-code', 'tools', 'atd', 'cli.ts')));
  assert.ok(!existsSync(join(out, 'claude-code', 'tools', 'atd', 'common.ts')));
  const result = await runCliBundle(cli, ['--help']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

async function runCliBundle(cli: string, args: string[]) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [
      cli,
      ...args,
    ]);
    return { status: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      status: typeof failure.code === 'number' ? failure.code : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
    };
  }
}
