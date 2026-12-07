import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { ValueError } from '../common.js';
import {
  DEFAULT_HITL,
  ensureWorkspaceHitlConfig,
  loadWorkspaceHitl,
  saveWorkspaceHitl,
  workspaceHitlConfigPath,
} from '../hitl_config.js';
import { initRun } from '../init_run.js';
import { tempDir } from './helpers.js';

test('missing workspace config defaults to cases only and is created once', async (t) => {
  const dir = await tempDir(t);
  const first = ensureWorkspaceHitlConfig(dir.path);
  assert.equal(first.path, join(dir.path, 'config.json'));
  assert.deepEqual(first.config, {
    requirement: false,
    strategy: false,
    test_points: false,
    cases: true,
  });
  assert.equal(first.created, true);
  const second = ensureWorkspaceHitlConfig(dir.path);
  assert.equal(second.created, false);
});

test('load reports missing workspace config without creating it', async (t) => {
  const dir = await tempDir(t);
  const loaded = loadWorkspaceHitl(dir.path);
  assert.equal(loaded.exists, false);
  assert.deepEqual(loaded.config, DEFAULT_HITL);
  assert.equal(existsSync(workspaceHitlConfigPath(dir.path)), false);
});

test('save preserves unrelated workspace config keys', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(
    workspaceHitlConfigPath(dir.path),
    JSON.stringify({ version: 1, theme: 'calm', hitl: DEFAULT_HITL }, null, 2),
  );
  saveWorkspaceHitl(dir.path, { requirement: true, cases: false });
  const raw = JSON.parse(
    readFileSync(workspaceHitlConfigPath(dir.path), 'utf8'),
  ) as Record<string, any>;
  assert.equal(raw.theme, 'calm');
  assert.equal(raw.hitl.requirement, true);
  assert.equal(raw.hitl.cases, false);
  assert.equal(raw.hitl.strategy, false);
  assert.equal(raw.hitl.test_points, false);
});

test('invalid config fails closed', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(workspaceHitlConfigPath(dir.path), '{bad json');
  assert.throws(() => loadWorkspaceHitl(dir.path), ValueError);
});

test('non-boolean known field fails closed', async (t) => {
  const dir = await tempDir(t);
  writeFileSync(
    workspaceHitlConfigPath(dir.path),
    JSON.stringify({ version: 1, hitl: { ...DEFAULT_HITL, cases: 'yes' } }),
  );
  assert.throws(() => loadWorkspaceHitl(dir.path), ValueError);
});

test('initRun snapshots workspace hitl into run.json', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const root = join(dir.path, '.atd');
  const runDir = initRun(root, 'P1', 'RUN-1', [doc]);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    any
  >;
  assert.equal(run.hitl.cases, true);
  assert.equal(run.hitl.requirement, false);
  assert.equal(run.hitl.source, 'workspace');
  assert.equal(run.hitl.config_version, 1);
  assert.ok(run.hitl.snapshot_at);

  const workspace = JSON.parse(
    readFileSync(join(root, 'config.json'), 'utf8'),
  ) as Record<string, any>;
  assert.equal(workspace.hitl.cases, true);
});

test('initRun ignores legacy project hitl config', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const root = join(dir.path, '.atd');
  mkdirSync(join(root, 'projects', 'P1'), { recursive: true });
  writeFileSync(
    join(root, 'projects', 'P1', 'config.json'),
    JSON.stringify({
      version: 1,
      hitl: {
        requirement: true,
        strategy: true,
        test_points: true,
        cases: false,
      },
    }),
  );
  const runDir = initRun(root, 'P1', 'RUN-1', [doc]);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    any
  >;
  assert.equal(run.hitl.requirement, false);
  assert.equal(run.hitl.cases, true);
  assert.equal(run.hitl.source, 'workspace');
});
