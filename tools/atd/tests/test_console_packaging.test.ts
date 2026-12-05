import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runScript, tempDir } from './helpers.js';

function hasCommand(command: string): boolean {
  try {
    return spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs: number,
  pollMs = 100,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return predicate();
}

test(
  'built console serves health and static',
  { skip: !hasCommand('node') || !hasCommand('npm') },
  async (t) => {
    const tmp = await tempDir(t);
    const out = join(tmp.path, 'dist');
    const build = await runScript('build.mjs', [
      '--target',
      'claude-code',
      '--out',
      out,
    ]);
    assert.equal(build.status, 0, build.stdout + build.stderr);

    const root = join(tmp.path, '.atd');
    mkdirSync(root);
    const proc = spawn(
      process.execPath,
      [
        join(out, 'claude-code', 'console', 'main.js'),
        '--root',
        root,
        '--port',
        '0',
        '--token',
        'test-token',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], cwd: tmp.path },
    );
    let stdoutData = '';
    let stderrData = '';
    proc.stdout?.on('data', (chunk) => {
      stdoutData += String(chunk);
    });
    proc.stderr?.on('data', (chunk) => {
      stderrData += String(chunk);
    });

    try {
      const infoPath = join(root, 'console.json');
      const appeared = await waitFor(
        () => statSyncSafe(infoPath) && proc.exitCode === null,
        10_000,
      );
      if (!appeared) {
        assert.fail(
          'console.json was not written; ' +
            `stdout=${JSON.stringify(stdoutData)} ` +
            `stderr=${JSON.stringify(stderrData)}`,
        );
      }
      const info = JSON.parse(readFileSync(infoPath, 'utf8'));
      assert.equal(info['token'], 'test-token');
      assert.ok(info['port'] > 0);
      assert.equal(statSync(infoPath).mode & 0o777, 0o600);

      const base = `http://127.0.0.1:${info['port']}`;
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      assert.equal(
        ((await health.json()) as Record<string, unknown>)['status'],
        'ok',
      );

      const index = await fetch(`${base}/`);
      assert.equal(index.status, 200);
      assert.ok((await index.text()).includes('<div id="root"'));

      const effective = await fetch(`${base}/api/rules/effective`, {
        headers: { 'x-atd-token': 'test-token' },
      });
      assert.equal(effective.status, 200);
      const rules = (await effective.json()) as {
        selected: Array<{ id: string }>;
      };
      assert.ok(rules.selected.some((item) => item.id === 'QA-COV-001'));

      const missing = await fetch(`${base}/api/nope`, {
        headers: { 'x-atd-token': 'test-token' },
      });
      assert.equal(missing.status, 404);
      assert.equal(
        ((await missing.json()) as Record<string, unknown>)['error'],
        'not_found',
      );
    } finally {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            proc.kill('SIGKILL');
          }, 5000);
          proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }

    assert.ok(!stdoutData.includes('test-token'));
    assert.ok(!stderrData.includes('test-token'));
    assert.ok(!statSyncSafe(join(root, 'console.json')));
  },
);

function statSyncSafe(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}
