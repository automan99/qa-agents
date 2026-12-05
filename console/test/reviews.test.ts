import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { REVIEW_ERROR_STATUS } from '../src/toolPlane.js';
import { TOKEN, runCli } from './helpers.js';

interface ReviewFixture {
  root: string;
  runDir: string;
  id: string;
}

async function reviewFixture(): Promise<ReviewFixture> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-reviews-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      phases: {},
      gates: { G4: 'pass' },
      hitl: { test_points: false, cases: true },
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      test_cases: [{ case_id: 'TC-001', title: '登录成功返回会话' }],
    }),
  );
  const opened = await runCli([
    'open-review', '--run-dir', runDir, '--stage', 'cases', '--json',
  ]);
  assert.equal(opened.status, 0, opened.stderr);
  const id = JSON.parse(opened.stdout).review.review_id as string;
  return { root, runDir, id };
}

test('maps review_not_active to 409', () => {
  assert.equal(REVIEW_ERROR_STATUS.review_not_active, 409);
});

test('lists, marks, unmarks, and submits a review via the tool plane', async () => {
  const { root } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  const list = await app.inject({
    url: '/api/runs/P1/RUN-1/reviews',
    headers: auth,
  });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().items.length, 1);
  const id = list.json().items[0].review_id as string;
  assert.equal(list.json().items[0].status, 'open');
  assert.equal(list.json().items[0].stale, false);

  const mark = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/reviews/${id}/marks`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { item_id: 'TC-001', note: 'x' },
  });
  assert.equal(mark.statusCode, 200, mark.body);
  assert.equal(mark.json().marks.length, 1);
  assert.equal(mark.json().marks[0].item_id, 'TC-001');

  const unmark = await app.inject({
    method: 'DELETE',
    url: `/api/runs/P1/RUN-1/reviews/${id}/marks/TC-001`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(unmark.statusCode, 200, unmark.body);
  assert.equal(unmark.json().marks.length, 0);

  const submit = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/reviews/${id}/submit`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(submit.statusCode, 200, submit.body);
  assert.equal(submit.json().ok, true);
  assert.equal(submit.json().review.status, 'approved');

  const again = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/reviews/${id}/submit`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error, 'already_submitted');

  await app.close();
});

test('review writes reject unauthenticated, non-JSON, and cross-origin requests', async () => {
  const { root, id } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const url = `/api/runs/P1/RUN-1/reviews/${id}/marks`;

  const noAuth = await app.inject({
    method: 'POST',
    url,
    payload: { item_id: 'TC-001', note: 'x' },
  });
  assert.equal(noAuth.statusCode, 401);

  const noJson = await app.inject({
    method: 'POST',
    url,
    headers: { 'x-atd-token': TOKEN, 'content-type': 'text/plain' },
    payload: JSON.stringify({ item_id: 'TC-001', note: 'x' }),
  });
  assert.equal(noJson.statusCode, 415);

  const crossOrigin = await app.inject({
    method: 'POST',
    url,
    headers: {
      'x-atd-token': TOKEN,
      'content-type': 'application/json',
      origin: 'http://evil.example',
      host: '127.0.0.1:5174',
    },
    payload: { item_id: 'TC-001', note: 'x' },
  });
  assert.equal(crossOrigin.statusCode, 403);

  await app.close();
});

test('DELETE marks rejects cross-origin and non-JSON requests', async () => {
  const { root, id } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const url = `/api/runs/P1/RUN-1/reviews/${id}/marks/TC-001`;

  const marked = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/reviews/${id}/marks`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { item_id: 'TC-001', note: 'x' },
  });
  assert.equal(marked.statusCode, 200, marked.body);

  const crossOrigin = await app.inject({
    method: 'DELETE',
    url,
    headers: {
      ...auth,
      'content-type': 'application/json',
      origin: 'http://evil.example',
      host: '127.0.0.1:5174',
    },
    payload: {},
  });
  assert.equal(crossOrigin.statusCode, 403);
  assert.equal(crossOrigin.json().error, 'forbidden_origin');

  const nonJson = await app.inject({
    method: 'DELETE',
    url,
    headers: { ...auth, 'content-type': 'text/plain' },
    payload: 'x',
  });
  assert.equal(nonJson.statusCode, 415);

  const noAuth = await app.inject({
    method: 'DELETE',
    url,
    headers: { 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(noAuth.statusCode, 401);

  const normal = await app.inject({
    method: 'DELETE',
    url,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(normal.statusCode, 200, normal.body);
  assert.equal(normal.json().marks.length, 0);

  await app.close();
});

test('review reads and writes map tool errors to HTTP statuses', async () => {
  const { root, id } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const json = { ...auth, 'content-type': 'application/json' };

  const byStage = await app.inject({
    url: '/api/runs/P1/RUN-1/reviews?stage=cases',
    headers: auth,
  });
  assert.equal(byStage.statusCode, 200, byStage.body);
  assert.equal(byStage.json().items.length, 1);

  const badStage = await app.inject({
    url: '/api/runs/P1/RUN-1/reviews?stage=nope',
    headers: auth,
  });
  assert.equal(badStage.statusCode, 400);
  assert.equal(badStage.json().error, 'invalid_stage');

  const one = await app.inject({
    url: `/api/runs/P1/RUN-1/reviews/${id}`,
    headers: auth,
  });
  assert.equal(one.statusCode, 200, one.body);
  assert.equal(one.json().review_id, id);

  const missing = await app.inject({
    url: '/api/runs/P1/RUN-1/reviews/REV-cases-missing',
    headers: auth,
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, 'unknown_review');

  const badItem = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/reviews/${id}/marks`,
    headers: json,
    payload: { item_id: 'TC-999', note: 'x' },
  });
  assert.equal(badItem.statusCode, 400);
  assert.equal(badItem.json().error, 'invalid_item');

  const emptyNote = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/reviews/${id}/marks`,
    headers: json,
    payload: { item_id: 'TC-001', note: '  ' },
  });
  assert.equal(emptyNote.statusCode, 400);
  assert.equal(emptyNote.json().error, 'invalid_request');

  const badBody = await app.inject({
    method: 'POST',
    url: `/api/runs/P1/RUN-1/reviews/${id}/marks`,
    headers: json,
    payload: { item_id: 1, note: 'x' },
  });
  assert.equal(badBody.statusCode, 400);
  assert.equal(badBody.json().error, 'invalid_request');

  const missingRun = await app.inject({
    url: '/api/runs/P1/NOPE/reviews',
    headers: auth,
  });
  assert.equal(missingRun.statusCode, 404);
  assert.equal(missingRun.json().error, 'run_not_found');

  await app.close();
});

test('get and set project hitl', async () => {
  const { root } = await reviewFixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  const initial = await app.inject({
    url: '/api/projects/P1/hitl',
    headers: auth,
  });
  assert.equal(initial.statusCode, 200, initial.body);
  assert.equal(initial.json().exists, false);
  assert.equal(initial.json().config.cases, true);

  const put = await app.inject({
    method: 'PUT',
    url: '/api/projects/P1/hitl',
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { requirement: true, cases: false },
  });
  assert.equal(put.statusCode, 200, put.body);
  assert.equal(put.json().config.requirement, true);
  assert.equal(put.json().config.cases, false);

  const got = await app.inject({
    url: '/api/projects/P1/hitl',
    headers: auth,
  });
  assert.equal(got.statusCode, 200, got.body);
  assert.equal(got.json().exists, true);
  assert.equal(got.json().config.requirement, true);
  assert.equal(got.json().config.cases, false);

  const badValue = await app.inject({
    method: 'PUT',
    url: '/api/projects/P1/hitl',
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { cases: 'yes' },
  });
  assert.equal(badValue.statusCode, 400);
  assert.equal(badValue.json().error, 'invalid_request');

  const empty = await app.inject({
    method: 'PUT',
    url: '/api/projects/P1/hitl',
    headers: { ...auth, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.json().error, 'invalid_request');

  const unauthorized = await app.inject({
    url: '/api/projects/P1/hitl',
  });
  assert.equal(unauthorized.statusCode, 401);

  await app.close();
});
