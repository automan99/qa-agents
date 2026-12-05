import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { initRun } from '../init_run.js';
import { runCli, tempDir } from './helpers.js';

async function run(t: { after: (fn: () => void) => void }): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
}

test('ask/answer/get/list via the CLI', async (t) => {
  const runDir = await run(t);
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  assert.equal(asked.status, 0, asked.stderr);
  const decision = JSON.parse(asked.stdout) as { decision_id: string };
  assert.ok(decision.decision_id);

  const answered = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', decision.decision_id,
    '--option-id', '7d', '--via', 'cli', '--json',
  ]);
  assert.equal(answered.status, 0, answered.stderr);
  assert.equal(JSON.parse(answered.stdout).ok, true);

  const got = await runCli([
    'get-decision', '--run-dir', runDir, '--id', decision.decision_id, '--json',
  ]);
  assert.equal(JSON.parse(got.stdout).answer.option_id, '7d');

  const listed = await runCli([
    'list-decisions', '--run-dir', runDir, '--status', 'answered', '--json',
  ]);
  assert.equal(JSON.parse(listed.stdout).items.length, 1);
});

test('conflicting answer exits 1 with JSON', async (t) => {
  const runDir = await run(t);
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  const id = JSON.parse(asked.stdout).decision_id as string;
  await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--option-id', '7d', '--via', 'cli', '--json',
  ]);
  const conflict = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--option-id', '15d', '--via', 'console', '--json',
  ]);
  assert.equal(conflict.status, 1);
  const body = JSON.parse(conflict.stdout);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'already_answered');
  assert.equal(body.decision.answer.option_id, '7d');
});

test('rejects --via tool', async (t) => {
  const runDir = await run(t);
  const result = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'clarify', '--question', 'Q', '--allow-custom', '--json',
  ]);
  const id = JSON.parse(result.stdout).decision_id as string;
  const bad = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--custom', 'x', '--via', 'tool', '--json',
  ]);
  assert.equal(bad.status, 2);
});

test('free-text values starting with --help are not help requests', async (t) => {
  const runDir = await run(t);
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'clarify', '--question', '--help', '--allow-custom', '--json',
  ]);
  assert.equal(asked.status, 0, asked.stderr);
  const decision = JSON.parse(asked.stdout) as {
    decision_id: string;
    question: string;
  };
  assert.equal(decision.question, '--help');

  const answered = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', decision.decision_id,
    '--custom', '--help', '--via', 'cli', '--json',
  ]);
  assert.equal(answered.status, 0, answered.stderr);
  assert.equal(
    JSON.parse(answered.stdout).decision.answer.custom,
    '--help',
  );
});
