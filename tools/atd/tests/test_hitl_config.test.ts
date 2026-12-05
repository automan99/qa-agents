import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { ValueError } from '../common.js';
import {
  DEFAULT_HITL,
  ensureProjectHitlConfig,
  hitlConfigPath,
  loadProjectHitl,
  saveProjectHitl,
} from '../hitl_config.js';
import { initRun } from '../init_run.js';
import { tempDir } from './helpers.js';

test('missing config defaults to cases only and is created once', async (t) => {
  const dir = await tempDir(t);
  const first = ensureProjectHitlConfig(dir.path, 'P1');
  assert.deepEqual(first.config, {
    requirement: false,
    strategy: false,
    test_points: false,
    cases: true,
  });
  assert.equal(first.created, true);
  const second = ensureProjectHitlConfig(dir.path, 'P1');
  assert.equal(second.created, false);
});

test('save preserves unrelated project config keys', async (t) => {
  const dir = await tempDir(t);
  mkdirSync(join(dir.path, 'projects', 'P1'), { recursive: true });
  writeFileSync(
    hitlConfigPath(dir.path, 'P1'),
    JSON.stringify({ version: 1, theme: 'calm', hitl: DEFAULT_HITL }, null, 2),
  );
  saveProjectHitl(dir.path, 'P1', { requirement: true, cases: false });
  const raw = JSON.parse(
    readFileSync(hitlConfigPath(dir.path, 'P1'), 'utf8'),
  ) as Record<string, any>;
  assert.equal(raw.theme, 'calm');
  assert.equal(raw.hitl.requirement, true);
  assert.equal(raw.hitl.cases, false);
  assert.equal(raw.hitl.strategy, false);
  assert.equal(raw.hitl.test_points, false);
});

test('invalid config fails closed', async (t) => {
  const dir = await tempDir(t);
  mkdirSync(join(dir.path, 'projects', 'P1'), { recursive: true });
  writeFileSync(hitlConfigPath(dir.path, 'P1'), '{bad json');
  assert.throws(() => loadProjectHitl(dir.path, 'P1'), ValueError);
});

test('non-boolean known field fails closed', async (t) => {
  const dir = await tempDir(t);
  mkdirSync(join(dir.path, 'projects', 'P1'), { recursive: true });
  writeFileSync(
    hitlConfigPath(dir.path, 'P1'),
    JSON.stringify({ version: 1, hitl: { ...DEFAULT_HITL, cases: 'yes' } }),
  );
  assert.throws(() => loadProjectHitl(dir.path, 'P1'), ValueError);
});

test('initRun snapshots hitl into run.json', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    any
  >;
  assert.equal(run.hitl.cases, true);
  assert.equal(run.hitl.requirement, false);
  assert.equal(run.hitl.source, 'project');
  assert.equal(run.hitl.config_version, 1);
  assert.ok(run.hitl.snapshot_at);
});
