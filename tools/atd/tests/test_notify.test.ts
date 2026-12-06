import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';

import { notifySession } from '../notify.js';
import { tempDir } from './helpers.js';

/**
 * Claude Code 的 uds-messaging inbox 接线（见二进制内自带的提示）：
 *   {"type":"auth","token":"..."}
 *   {"type":"user","message":{"role":"user","content":"..."}}
 * auth 之后的每一行都必须是可解析的 JSON，否则该行被静默丢弃。
 * 这里的假 inbox 严格按此解析，用来证明 notifySession 发出的帧可被接收。
 */
async function startInbox(socketPath: string): Promise<{
  frames: unknown[];
  ended: Promise<void>;
  close: () => Promise<void>;
}> {
  const frames: unknown[] = [];
  let resolveEnded: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });

  const server = createServer((socket: Socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    const handle = (line: string): void => {
      try {
        frames.push(JSON.parse(line));
      } catch {
        frames.push({ unparseable: line });
      }
    };
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index !== -1) {
        handle(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
      }
    });
    socket.on('end', () => {
      if (buffer.trim()) {
        handle(buffer);
      }
      resolveEnded();
    });
    socket.on('close', resolveEnded);
  });

  const close = (): Promise<void> =>
    new Promise((resolve) => server.close(() => resolve()));

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve({ frames, ended, close }));
  });
}

test(
  'sends a JSON user frame after the auth line',
  { timeout: 5000 },
  async (t) => {
    const dir = await tempDir(t);
    const socketPath = join(dir.path, 'inbox.sock');
    const inbox = await startInbox(socketPath);
    t.after(() => inbox.close());

    process.env.CLAUDE_CODE_MESSAGING_SOCKET = socketPath;
    process.env.CLAUDE_CODE_MESSAGING_TOKEN = 'test-token';
    process.env.ATD_DECISION_NOTIFY = '1';
    t.after(() => {
      delete process.env.CLAUDE_CODE_MESSAGING_SOCKET;
      delete process.env.CLAUDE_CODE_MESSAGING_TOKEN;
      delete process.env.ATD_DECISION_NOTIFY;
    });

    const delivered = notifySession(
      'ATD decision DEC-1 answered in console: 7 天\n请继续。',
      'ATD_DECISION_NOTIFY',
    );

    assert.equal(delivered, true);
    await inbox.ended;
    assert.deepEqual(inbox.frames, [
      { type: 'auth', token: 'test-token' },
      {
        type: 'user',
        message: {
          role: 'user',
          content: 'ATD decision DEC-1 answered in console: 7 天\n请继续。',
        },
      },
    ]);
  },
);
