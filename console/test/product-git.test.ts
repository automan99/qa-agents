import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gitBranch,
  gitChangedFiles,
  gitLastCommit,
  gitLog,
} from '../src/product/git.js';

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'atd-product-git-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: dir,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  await mkdir(join(dir, 'cases', '交易', '订单退款'), { recursive: true });
  await writeFile(
    join(dir, 'cases', '交易', '订单退款', 'cases.yaml'),
    '- case_code: TC-1\n',
  );
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'add cases'], { cwd: dir });
  return dir;
}

test('non-git root degrades to unavailable without throwing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atd-product-nogit-'));
  const state = await gitBranch(dir);
  assert.equal(state.available, false);
  assert.equal(state.branch, null);
  assert.equal(await gitLastCommit(dir, ['cases']), null);
  assert.deepEqual(await gitLog(dir, ['cases']), []);
  const changes = await gitChangedFiles(dir, ['cases']);
  assert.equal(changes.available, false);
  assert.deepEqual(changes.paths, []);
});

test('reports branch, last commit, log, and changed files', async () => {
  const dir = await repo();
  const branch = await gitBranch(dir);
  assert.equal(branch.available, true);
  assert.equal(branch.branch, 'main');

  const commit = await gitLastCommit(dir, ['cases']);
  assert.match(commit?.sha ?? '', /^[0-9a-f]{40}$/);
  assert.equal(commit?.subject, 'add cases');
  assert.match(commit?.shortSha ?? '', /^[0-9a-f]{7,}$/);
  assert.match(commit?.at ?? '', /^\d{4}-\d{2}-\d{2}T/);

  const head = await gitLastCommit(dir, []);
  assert.equal(head?.sha, commit?.sha);

  const log = await gitLog(dir, ['cases'], 5);
  assert.equal(log.length, 1);
  assert.equal(log[0].sha, commit?.sha);

  await writeFile(
    join(dir, 'cases', '交易', '订单退款', 'cases.yaml'),
    '- case_code: TC-2\n',
  );
  await writeFile(
    join(dir, 'cases', '交易', '订单退款', 'new.yaml'),
    '- case_code: TC-3\n',
  );
  const changes = await gitChangedFiles(dir, ['cases']);
  assert.equal(changes.available, true);
  assert.deepEqual(changes.paths.sort(), [
    'cases/交易/订单退款/cases.yaml',
    'cases/交易/订单退款/new.yaml',
  ]);

  const limited = await gitChangedFiles(dir, ['specs']);
  assert.deepEqual(limited.paths, []);
});
