import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { loadJson, utcNow, writeJsonAtomic } from '../common.js';
import { initRun } from '../init_run.js';
import { recordGate } from '../run_state.js';
import { runCli, tempDir } from './helpers.js';

async function hitlRun(
  t: { after: (fn: () => void) => void },
  dag: 'first-design' | 'change' = 'first-design',
  hitl = { requirement: false, strategy: false, test_points: false, cases: true },
): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc], dag);
  const run = loadJson(join(runDir, 'run.json'));
  run.hitl = { ...hitl, source: 'workspace', config_version: 1, snapshot_at: utcNow() };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}

function writeTestCases(
  runDir: string,
  cases: Array<Record<string, unknown>>,
): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'test-case-ir.json'), {
    artifact_type: 'test_case_ir',
    schema_version: '2.0',
    test_cases: cases,
  });
}

test('review CLI happy path', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const opened = await runCli([
    'open-review',
    '--run-dir',
    runDir,
    '--stage',
    'cases',
    '--json',
  ]);
  assert.equal(opened.status, 0, opened.stderr);
  const id = JSON.parse(opened.stdout).review.review_id as string;
  assert.equal(
    (
      await runCli([
        'mark-review-item',
        '--run-dir',
        runDir,
        '--id',
        id,
        '--item',
        'TC-001',
        '--note',
        'x',
        '--json',
      ])
    ).status,
    0,
  );
  assert.equal(
    (
      await runCli([
        'unmark-review-item',
        '--run-dir',
        runDir,
        '--id',
        id,
        '--item',
        'TC-001',
        '--json',
      ])
    ).status,
    0,
  );
  assert.equal(
    (
      await runCli(['submit-review', '--run-dir', runDir, '--id', id, '--json'])
    ).status,
    0,
  );
  const listed = await runCli(['list-reviews', '--run-dir', runDir, '--json']);
  assert.equal(JSON.parse(listed.stdout).items[0].status, 'approved');
  const got = await runCli([
    'get-review',
    '--run-dir',
    runDir,
    '--stage',
    'cases',
    '--json',
  ]);
  assert.equal(JSON.parse(got.stdout).review_id, id);
  const check = await runCli([
    'check-review',
    '--run-dir',
    runDir,
    '--stage',
    'cases',
    '--json',
  ]);
  assert.equal(JSON.parse(check.stdout).ok, true);
});

test('get/set hitl via CLI', async (t) => {
  const dir = await tempDir(t);
  const set = await runCli([
    'set-hitl',
    '--root',
    dir.path,
    '--enable',
    'requirement,cases',
    '--disable',
    'strategy',
    '--json',
  ]);
  assert.equal(set.status, 0, set.stderr);
  const got = JSON.parse(
    (await runCli(['get-hitl', '--root', dir.path, '--json'])).stdout,
  );
  assert.equal(got.config.requirement, true);
  assert.equal(got.config.strategy, false);
  assert.equal(got.config.cases, true);
  assert.equal(got.path, join(dir.path, 'config.json'));
});

test('hitl CLI rejects the removed --project flag', async (t) => {
  const dir = await tempDir(t);
  const result = await runCli([
    'get-hitl',
    '--root',
    dir.path,
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unrecognized arguments/);
});

test('set-hitl rejects overlapping or empty stage lists', async (t) => {
  const dir = await tempDir(t);
  const overlap = await runCli([
    'set-hitl',
    '--root',
    dir.path,
    '--enable',
    'cases',
    '--disable',
    'cases',
    '--json',
  ]);
  assert.equal(overlap.status, 1);
  assert.equal(JSON.parse(overlap.stdout).error, 'invalid_request');
  const empty = await runCli([
    'set-hitl',
    '--root',
    dir.path,
    '--json',
  ]);
  assert.equal(empty.status, 1);
});

test('review errors are JSON and non-zero', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  const bad = await runCli([
    'mark-review-item',
    '--run-dir',
    runDir,
    '--id',
    'REV-x',
    '--item',
    'TC-1',
    '--note',
    'x',
    '--json',
  ]);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).error, 'unknown_review');
});

test('reopen-review via CLI keeps the declared scope', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const id = JSON.parse(
    (
      await runCli([
        'open-review',
        '--run-dir',
        runDir,
        '--stage',
        'cases',
        '--json',
      ])
    ).stdout,
  ).review.review_id as string;
  await runCli([
    'mark-review-item',
    '--run-dir',
    runDir,
    '--id',
    id,
    '--item',
    'TC-001',
    '--note',
    'x',
    '--json',
  ]);
  await runCli(['submit-review', '--run-dir', runDir, '--id', id, '--json']);
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A fixed' }]);
  const reopened = await runCli([
    'reopen-review',
    '--run-dir',
    runDir,
    '--id',
    id,
    '--items',
    'TC-001',
    '--json',
  ]);
  assert.equal(reopened.status, 0, reopened.stderr);
  assert.equal(JSON.parse(reopened.stdout).round, 2);
});

test('simultaneous submit-review has exactly one winner', async (t) => {
  const runDir = await hitlRun(t, 'first-design');
  writeTestCases(runDir, [{ case_id: 'TC-001', title: 'A' }]);
  recordGate(runDir, 'G4', 'pass');
  const id = JSON.parse(
    (
      await runCli([
        'open-review',
        '--run-dir',
        runDir,
        '--stage',
        'cases',
        '--json',
      ])
    ).stdout,
  ).review.review_id as string;
  const [a, b] = await Promise.all([
    runCli(['submit-review', '--run-dir', runDir, '--id', id, '--json']),
    runCli(['submit-review', '--run-dir', runDir, '--id', id, '--json']),
  ]);
  const winners = [a, b].filter((result) => result.status === 0);
  const losers = [a, b].filter((result) => result.status !== 0);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.match(losers[0].stdout, /already_submitted/);
});
