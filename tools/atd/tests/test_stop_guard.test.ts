import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { evaluateStop, evaluateTurn } from '../stop_guard.js';
import { tempDir } from './helpers.js';

interface Entry {
  type: string;
  isSidechain?: boolean;
  message?: { role?: string; content?: unknown };
}

function line(entry: Entry): string {
  return JSON.stringify(entry) + '\n';
}

function prompt(text: string): Entry {
  return { type: 'user', message: { role: 'user', content: text } };
}

function toolResult(): Entry {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }],
    },
  };
}

function toolUse(
  name: string,
  input: unknown,
  sidechain = false,
): Entry {
  return {
    type: 'assistant',
    isSidechain: sidechain,
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', name, input }],
    },
  };
}

function askDecision(
  runDir = '/runs/RUN-1',
  sidechain = false,
): Entry {
  return toolUse(
    'Bash',
    {
      command:
        `node cli.js ask-decision --run-dir ${runDir} --phase A8 ` +
        '--id DEC-1 --question "继续吗？"',
    },
    sidechain,
  );
}

function backgroundWait(): Entry {
  return toolUse('Bash', {
    command:
      'node cli.js wait-for-decisions --run-dir /runs/RUN-1 ' +
      '--ids DEC-1 --timeout 3600 --json',
    run_in_background: true,
  });
}

test('allows when the current turn never called ask-decision', () => {
  const transcript =
    line(prompt('继续')) +
    line(toolUse('Bash', { command: 'node cli.js status' })) +
    line(toolResult());
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'allow');
});

test('blocks when ask-decision has no following background wait', () => {
  const transcript =
    line(prompt('继续')) + line(askDecision()) + line(toolResult());
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'block');
  assert.match(result.reason, /wait-for-decisions/);
});

test('allows when a background wait follows ask-decision', () => {
  const transcript =
    line(prompt('继续')) +
    line(askDecision()) +
    line(toolResult()) +
    line(backgroundWait()) +
    line(toolResult());
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'allow');
});

test('blocks when the wait was started before the ask', () => {
  const transcript =
    line(prompt('继续')) +
    line(backgroundWait()) +
    line(askDecision()) +
    line(toolResult());
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'block');
});

test('blocks when the wait is not a background task', () => {
  const transcript =
    line(prompt('继续')) +
    line(askDecision()) +
    line(
      toolUse('Bash', {
        command:
          'node cli.js wait-for-decisions --run-dir /runs/RUN-1 ' +
          '--ids DEC-1 --timeout 3600 --json',
      }),
    );
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'block');
});

test('allows when ask-decision belongs to a previous turn', () => {
  const transcript =
    line(prompt('第一轮')) +
    line(askDecision()) +
    line(prompt('第二轮')) +
    line(toolUse('Bash', { command: 'node cli.js status' }));
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'allow');
});

test('ignores ask-decision calls made by sidechains', () => {
  const transcript =
    line(prompt('继续')) + line(askDecision('/runs/RUN-1', true)) + line(toolResult());
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'allow');
});

test('ignores sidechain prompts when locating the turn boundary', () => {
  const transcript =
    line(prompt('继续')) +
    line(askDecision()) +
    line({
      type: 'user',
      isSidechain: true,
      message: { role: 'user', content: '子代理任务' },
    } as Entry) +
    line(toolUse('Bash', { command: 'node cli.js status' }, true));
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'block');
});

test('allows when a stop hook block is already active', async (t) => {
  const temp = await tempDir(t);
  const transcriptPath = join(temp.path, 'transcript.jsonl');
  writeFileSync(
    transcriptPath,
    line(prompt('继续')) + line(askDecision()) + line(toolResult()),
  );
  const result = evaluateStop({
    transcript_path: transcriptPath,
    stop_hook_active: true,
  });
  assert.equal(result.decision, 'allow');
});

test('allows when the transcript cannot be read', () => {
  const result = evaluateStop({ transcript_path: '/nonexistent/transcript' });
  assert.equal(result.decision, 'allow');
});

test('blocks a real transcript file with an unwaited decision', async (t) => {
  const temp = await tempDir(t);
  const transcriptPath = join(temp.path, 'transcript.jsonl');
  writeFileSync(
    transcriptPath,
    line(prompt('继续')) + line(askDecision()) + line(toolResult()),
  );
  const result = evaluateStop({ transcript_path: transcriptPath });
  assert.equal(result.decision, 'block');
});

test('allows malformed transcript lines', () => {
  const transcript =
    'not-json\n' +
    line(prompt('继续')) +
    line(toolUse('Bash', { command: 'node cli.js status' }));
  const result = evaluateTurn(transcript);
  assert.equal(result.decision, 'allow');
});
