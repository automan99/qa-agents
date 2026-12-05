import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import {
  getRequirement,
  listRequirements,
  productOverview,
} from '../src/product/requirements.js';
import { createProductFixture } from './product-fixtures.js';
import { TOKEN } from './helpers.js';

test('lists requirements with case, script, and design counts', async () => {
  const fixture = await createProductFixture();
  const { items } = await listRequirements(fixture.config);
  const refund = items.find((item) => item.id === '交易/订单退款');
  assert.equal(refund?.caseCount, 1);
  assert.equal(refund?.scriptCount, 2);
  assert.equal(refund?.unlinkedScriptCount, 1);
  assert.equal(refund?.designFileCount, 1);
  assert.equal(refund?.hasDesign, true);
  assert.equal(refund?.draftCount, null);
  assert.equal(refund?.publishedCount, null);
  assert.equal(refund?.linkedRun, null);
  assert.ok(refund?.lastCommit?.sha);
});

test('uncommitted changes mark the requirement', async () => {
  const fixture = await createProductFixture();
  await writeFile(
    join(fixture.root, 'cases/交易/订单退款/new.yaml'),
    '- case_code: TC-NEW\n',
  );
  const overview = await productOverview(fixture.config);
  const refund = overview.requirements.find(
    (item) => item.id === '交易/订单退款',
  );
  assert.equal(refund?.uncommitted, true);
  assert.equal(overview.uncommittedCount, 1);
});

test('overview reports branch and keyword/resource counts', async () => {
  const fixture = await createProductFixture();
  const overview = await productOverview(fixture.config);
  assert.equal(overview.branch, 'main');
  assert.ok(overview.lastCommit?.sha);
  assert.equal(overview.gitAvailable, true);
  assert.equal(overview.counts.keywordFiles, 1);
  assert.equal(overview.counts.resourceFiles, 1);
  assert.equal(overview.counts.requirements, 2);
  assert.equal(overview.counts.cases, 2);
  assert.equal(overview.counts.designFiles, 2);
  assert.equal(overview.uncommittedCount, 0);
  assert.deepEqual(overview.warnings, []);
});

test('requirement detail includes design, cases, scripts, commits, keywords and resources', async () => {
  const fixture = await createProductFixture();
  const detail = await getRequirement(fixture.config, '交易/订单退款');
  assert.equal(detail.cases.length, 1);
  assert.equal(detail.scripts.length, 2);
  assert.equal(detail.designFiles[0].path, 'specs/交易/订单退款/design.md');
  assert.equal(detail.commits.length, 1);
  assert.equal(detail.keywordFiles[0].path, 'keywords/order.py');
  assert.equal(detail.resourceFiles[0].path, 'resources/data.json');
  assert.ok(detail.lastCommit?.sha);
  assert.deepEqual(detail.linkedRuns, []);
});

test('missing product dirs yields empty requirements and warnings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-empty-'));
  const config = loadConfig({
    productRoot: root,
    root: join(root, '.atd'),
    token: TOKEN,
  });
  const overview = await productOverview(config);
  assert.deepEqual(overview.requirements, []);
  assert.ok(overview.warnings.length > 0);
  assert.equal(overview.gitAvailable, false);
});

test('unknown requirement is a 404', async () => {
  const fixture = await createProductFixture();
  await assert.rejects(
    () => getRequirement(fixture.config, '不存在/需求'),
    (error: unknown) =>
      error instanceof Error &&
      (error as { statusCode?: number }).statusCode === 404,
  );
});

test('empty product root inside a git repo ignores unrelated changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-product-empty-git-'));
  await writeFile(join(root, 'README.md'), 'one');
  execFileSync('git', ['init', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: root,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root });
  await writeFile(join(root, 'README.md'), 'two');
  await writeFile(join(root, 'other.txt'), 'x');

  const config = loadConfig({
    productRoot: root,
    root: join(root, '.atd'),
    token: TOKEN,
  });
  const overview = await productOverview(config);
  assert.deepEqual(overview.requirements, []);
  assert.equal(overview.uncommittedCount, 0);
  assert.ok(
    overview.warnings.some((warning) => warning.includes('缺少产品目录')),
  );
});
