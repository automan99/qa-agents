import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadConfig } from '../src/config.js';
import { answerDecision, listDecisions } from '../src/toolPlane.js';
import { TOKEN, runCli } from './helpers.js';

async function fixture(): Promise<{ root: string; runDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-decisions-'));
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

test('tool plane lists and answers a decision', async () => {
  const { root, runDir } = await fixture();
  const asked = await runCli([
    'ask-decision', '--run-dir', runDir, '--phase', 'A1',
    '--kind', 'choose', '--question', '选一个',
    '--option', '7d=7 天', '--option', '15d=15 天', '--json',
  ]);
  assert.equal(asked.status, 0, asked.stderr);
  const id = JSON.parse(asked.stdout).decision_id as string;
  const config = loadConfig({ root, token: TOKEN });

  const listed = await listDecisions(config, runDir);
  assert.equal(listed.items.length, 1);

  const answered = await answerDecision(config, runDir, id, {
    option_id: '7d',
  });
  assert.equal(answered.ok, true);
  assert.equal(answered.ok && answered.decision.answer?.option_id, '7d');

  const conflict = await answerDecision(config, runDir, id, {
    option_id: '15d',
  });
  assert.equal(conflict.ok, false);
  assert.equal(!conflict.ok && conflict.error, 'already_answered');
});
