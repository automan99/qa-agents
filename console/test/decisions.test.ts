import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(
  options: { expiresAt?: string | null } = {},
): Promise<{ root: string; runDir: string; id: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-decisions-api-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'decisions'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1', project_id: 'P1', dag: 'first-design',
      state: 'running', phases: {}, gates: {},
    }),
  );
  const id = 'DEC-A1-20261205T101500Z-1a2b';
  await writeFile(
    join(runDir, 'decisions', `${id}.json`),
    JSON.stringify({
      schema_version: '1.0', decision_id: id, run_id: 'RUN-1',
      project_id: 'P1', phase: 'A1', agent: null, kind: 'choose',
      question: '选一个', context: null,
      options: [{ id: '7d', label: '7 天' }, { id: '15d', label: '15 天' }],
      allow_custom: false, blocking: true, dedupe_key: null,
      source_refs: [], status: 'open', answer: null,
      answered_via: null, answered_by: null,
      created_at: '2026-12-05T10:15:00Z', answered_at: null,
      expires_at: options.expiresAt ?? null, consumed_at: null,
    }),
  );
  return { root, runDir, id };
}

test('lists decisions and answers via the tool plane', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  const list = await app.inject({
    url: '/api/runs/P1/RUN-1/decisions',
    headers: auth,
  });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items.length, 1);

  const answer = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { option_id: '7d' },
  });
  assert.equal(answer.statusCode, 200, answer.body);
  assert.equal(answer.json().decision.answer.option_id, '7d');

  const conflict = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { option_id: '15d' },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error, 'already_answered');
  await app.close();
});

test('rejects unauthenticated, non-JSON, and cross-origin writes', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const url = `/api/runs/P1/RUN-1/decisions/${id}/answer`;

  assert.equal(
    (await app.inject({ method: 'POST', url, payload: { option_id: '7d' } }))
      .statusCode,
    401,
  );
  assert.equal(
    (await app.inject({
      method: 'POST', url,
      headers: { 'x-atd-token': TOKEN, 'content-type': 'text/plain' },
      payload: { option_id: '7d' },
    })).statusCode,
    415,
  );
  assert.equal(
    (await app.inject({
      method: 'POST', url,
      headers: {
        'x-atd-token': TOKEN,
        'content-type': 'application/json',
        origin: 'http://evil.example',
        host: '127.0.0.1:5174',
      },
      payload: { option_id: '7d' },
    })).statusCode,
    403,
  );
  await app.close();
});

test('rejects invalid answer bodies and unknown decisions', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN, 'content-type': 'application/json' };
  const url = `/api/runs/P1/RUN-1/decisions/${id}/answer`;

  assert.equal(
    (await app.inject({ method: 'POST', url, headers: auth, payload: {} }))
      .statusCode,
    400,
  );
  assert.equal(
    (await app.inject({
      method: 'POST', url, headers: auth,
      payload: { option_id: '7d', custom: 'x' },
    })).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: '/api/runs/P1/RUN-1/decisions/DEC-MISSING/answer',
      headers: auth, payload: { option_id: '7d' },
    })).statusCode,
    404,
  );
  await app.close();
});

test('rejects traversal ids and wrong tokens', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN, 'content-type': 'application/json' };

  const traversal = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/decisions/..%2F..%2Fetc/answer',
    headers: auth,
    payload: { option_id: '7d' },
  });
  assert.equal(traversal.statusCode, 400, traversal.body);

  const wrongToken = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: { 'x-atd-token': 'wrong', 'content-type': 'application/json' },
    payload: { option_id: '7d' },
  });
  assert.equal(wrongToken.statusCode, 401);
  await app.close();
});

test('returns 400 for invalid options and 410 for expired decisions', async () => {
  const invalidFixture = await fixture();
  let app = buildServer(loadConfig({ root: invalidFixture.root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN, 'content-type': 'application/json' };
  const invalid = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${invalidFixture.id}/answer`,
    headers: auth,
    payload: { option_id: 'nope' },
  });
  assert.equal(invalid.statusCode, 400, invalid.body);
  await app.close();

  const expiredFixture = await fixture({
    expiresAt: '2000-01-01T00:00:00Z',
  });
  app = buildServer(loadConfig({ root: expiredFixture.root, token: TOKEN }));
  const expired = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${expiredFixture.id}/answer`,
    headers: auth,
    payload: { option_id: '7d' },
  });
  assert.equal(expired.statusCode, 410, expired.body);
  await app.close();
});

test('accepts the Vite dev origin', async () => {
  const { root, id } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/decisions/${id}/answer`,
    headers: {
      'x-atd-token': TOKEN,
      'content-type': 'application/json',
      origin: 'http://localhost:5173',
      host: '127.0.0.1:5174',
    },
    payload: { option_id: '7d' },
  });
  assert.equal(response.statusCode, 200, response.body);
  await app.close();
});
