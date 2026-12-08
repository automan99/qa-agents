import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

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
  assert.ok('Stop' in payload['hooks']);
  assert.ok(
    existsSync(join(root, 'tools', 'atd', 'stop_guard.js')),
    '打包产物应包含 stop 钩子',
  );
});

test('agent tool allowlists', async (t) => {
  const out = await build('claude-code', t);
  const root = join(out, 'claude-code', 'agents');
  const reviewer = readFileSync(join(root, 'independent-reviewer.md'), 'utf8');
  const profile = parseYaml(
    readFileSync(repoPath('runtime', 'profiles', 'independent-reviewer.agent.yaml'), 'utf8'),
  ) as any;
  const declared = (profile['agent']['tools'] as string[]).join(', ');
  assert.ok(
    reviewer.includes(`tools: ${declared}\n`),
    `rendered reviewer tools line should match profile: ${declared}`,
  );
  // 渲染出的评审员提示词必须体现工具独占 ID 的契约，而不是自行哈希。
  assert.ok(reviewer.includes('canonical_key'));
  assert.ok(reviewer.includes('不计算 SHA-256'));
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

test('build:atd produces a runnable CLI bundle', () => {
  const pkg = JSON.parse(readFileSync(repoPath('package.json'), 'utf8'));
  const script = String(pkg['scripts']?.['build:atd'] ?? '');
  // esbuild 的 ESM 输出需要 createRequire banner，否则依赖的 CJS 包会在
  // 动态 require 时崩溃（Dynamic require of "process" is not supported）。
  assert.match(script, /createRequire/);
  const built = spawnSync('npm', ['run', 'build:atd'], {
    cwd: repoPath(),
    encoding: 'utf8',
  });
  assert.equal(built.status, 0, `${built.stdout}${built.stderr}`);
  const help = spawnSync(
    process.execPath,
    [repoPath('tools', 'atd', 'dist', 'cli.js'), '--help'],
    { encoding: 'utf8' },
  );
  assert.equal(help.status, 0, `${help.stdout}${help.stderr}`);
  assert.match(help.stdout, /usage: atd/);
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
