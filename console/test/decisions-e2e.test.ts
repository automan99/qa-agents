import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN, runCli } from './helpers.js';

async function fixture(): Promise<{ root: string; runDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-decisions-e2e-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1', project_id: 'P1', dag: 'first-design',
      state: 'running', phases: {}, gates: {},
    }),
  );
  return { root, runDir };
}

test('console answer wins and CLI sees already_answered', async () => {
  const { root, runDir } = await fixture();
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  const id = JSON.parse(asked.stdout).decision_id as string;

  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN, 'content-type': 'application/json' };
  const answered = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: auth,
    payload: { option_id: '7d' },
  });
  assert.equal(answered.statusCode, 200, answered.body);

  const cliConflict = await runCli([
    'answer-decision', '--run-dir', runDir, '--id', id,
    '--option-id', '15d', '--via', 'cli', '--json',
  ]);
  assert.equal(cliConflict.status, 1);
  const body = JSON.parse(cliConflict.stdout);
  assert.equal(body.error, 'already_answered');
  assert.equal(body.decision.answer.option_id, '7d');
  assert.equal(body.decision.answered_via, 'console');
  await app.close();
});

test('simultaneous CLI answers have exactly one winner', async () => {
  const { runDir } = await fixture();
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  const id = JSON.parse(asked.stdout).decision_id as string;

  const [first, second] = await Promise.all([
    runCli([
      'answer-decision', '--run-dir', runDir, '--id', id,
      '--option-id', '7d', '--via', 'cli', '--json',
    ]),
    runCli([
      'answer-decision', '--run-dir', runDir, '--id', id,
      '--option-id', '15d', '--via', 'cli', '--json',
    ]),
  ]);
  const results = [first, second].map((result) => ({
    status: result.status,
    body: JSON.parse(result.stdout),
  }));
  const winners = results.filter((result) => result.body.ok === true);
  const losers = results.filter(
    (result) => result.body.error === 'already_answered',
  );
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(
    losers[0].body.decision.answer.option_id,
    winners[0].body.decision.answer.option_id,
  );
});
