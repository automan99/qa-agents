import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { appendFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  eventStream,
  formatSse,
  readEventsAfter,
  readLogs,
} from '../src/eventBus.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-events-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'logs'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-04T10:00:00Z',
      phases: {},
      gates: {},
    }),
  );
  await writeFile(
    join(runDir, 'logs', 'audit.jsonl'),
    JSON.stringify({
      timestamp: '2026-12-04T10:00:01Z',
      event: 'phase_started',
      phase: 'A1',
    }) +
      '\n' +
      '{bad json\n',
  );
  return runDir;
}

test('reads events by byte offset and returns logs', async () => {
  const runDir = await fixture();
  const first = await readEventsAfter(runDir, 0);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].event, 'phase_started');
  assert.equal(first.nextOffset > 0, true);

  const secondEvent = {
    timestamp: '2026-12-04T10:00:02Z',
    event: 'module_started',
    phase: 'A6',
    module: 'order',
  };
  await appendFile(runDir + '/logs/audit.jsonl', JSON.stringify(secondEvent) + '\n');
  const second = await readEventsAfter(runDir, first.nextOffset);
  assert.deepEqual(second.events, [secondEvent]);

  const logs = await readLogs(runDir);
  assert.equal(logs.length, 2);
  const filtered = await readLogs(runDir, { phase: 'A6' });
  assert.deepEqual(filtered, [secondEvent]);
  const limited = await readLogs(runDir, { limit: 1 });
  assert.deepEqual(limited, [secondEvent]);

  const sse = formatSse([secondEvent]);
  assert.ok(sse.startsWith('data: {'));
  assert.ok(sse.endsWith('\n\n'));
});

test('event and log endpoints return JSON', async () => {
  const runDir = await fixture();
  const root = runDir.split('/projects/')[0];
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const events = await app.inject({
    url: '/api/runs/P1/RUN-1/events?after=0',
    headers: auth,
  });
  assert.equal(events.statusCode, 200);
  assert.equal(events.json().events[0].event, 'phase_started');
  const logs = await app.inject({
    url: '/api/runs/P1/RUN-1/logs?phase=A1',
    headers: auth,
  });
  assert.equal(logs.statusCode, 200);
  assert.equal(logs.json().events.length, 1);
  await app.close();
});

test('event stream does not accumulate abort listeners', async () => {
  const runDir = await fixture();
  await writeFile(join(runDir, 'logs', 'audit.jsonl'), '');
  const controller = new AbortController();
  const iterator = eventStream(runDir, controller.signal, 5);
  const pending = iterator.next();
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const listeners = getEventListeners(controller.signal, 'abort').length;
    assert.ok(
      listeners <= 1,
      `expected at most one abort listener, got ${listeners}`,
    );
  } finally {
    controller.abort();
    await pending;
  }
});

test('SSE streams events with a query token', { timeout: 30000 }, async () => {
  const runDir = await fixture();
  const root = runDir.split('/projects/')[0];
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const controller = new AbortController();
  try {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/events?projectId=P1&runId=RUN-1&token=${TOKEN}`,
      { signal: controller.signal },
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = response.body?.getReader();
    assert.ok(reader);
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    assert.ok(text.includes('phase_started'));
  } finally {
    controller.abort();
    await app.close();
  }
});
