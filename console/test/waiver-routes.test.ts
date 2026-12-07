import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { SessionStore } from '../src/sessions.js';
import type { WaiverToolInvoker } from '../src/toolPlane.js';
import { TOKEN } from './helpers.js';

function fakeInvoke(options: { signFail?: Error } = {}): WaiverToolInvoker {
  return {
    async approveWaiver(runDir) {
      if (options.signFail) {
        throw options.signFail;
      }
      await writeFile(
        join(runDir, 'artifacts', 'coverage-waiver.json'),
        JSON.stringify({ waivers: [{ waiver_id: 'WVR-1' }] }),
        'utf8',
      );
      return { waivers: ['WVR-1'] };
    },
    async checkCoverage() {
      return { summary: {}, metrics: {}, gaps: [] };
    },
    async checkGate() {
      return {
        gate: 'G4',
        status: 'pass',
        blockers: [],
        warnings: [],
      };
    },
  };
}

async function fixture(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<{ productRoot: string; root: string; stateDir: string }> {
  const productRoot = await mkdtemp(join(tmpdir(), 'atd-waiver-routes-'));
  t.after(() => rm(productRoot, { recursive: true, force: true }));
  const root = join(productRoot, '.atd');
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
    }),
    'utf8',
  );
  await writeFile(
    join(runDir, 'waiver-requests.json'),
    JSON.stringify({
      requests: [
        {
          waiver_id: 'WVR-1',
          obligation_id: 'OBL-1',
          risk_level: 'HIGH',
          expires_at: new Date(
            Date.now() + 20 * 86_400_000,
          ).toISOString(),
        },
      ],
    }),
    'utf8',
  );
  return { productRoot, root, stateDir: join(productRoot, 'state') };
}

test('token mode returns 409 link_requires_oauth', async (t) => {
  const f = await fixture(t);
  const app = buildServer(
    loadConfig({ root: f.root, token: TOKEN, stateDir: f.stateDir }),
    { waiverInvoke: fakeInvoke() },
  );
  const res = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/links',
    headers: {
      'x-atd-token': TOKEN,
      'content-type': 'application/json',
    },
    payload: {},
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'link_requires_oauth');
});

test('oauth mode generates a link and the public page requires a session', async (t) => {
  const f = await fixture(t);
  const sessions = new SessionStore();
  const app = buildServer(
    loadConfig({
      root: f.root,
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
      stateDir: f.stateDir,
    }),
    { sessions, waiverInvoke: fakeInvoke() },
  );
  const { id } = sessions.create({
    id: 'tp-1',
    name: '张三',
    email: null,
  });
  const cookie = `atd_session=${id}`;
  const gen = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/links',
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(gen.statusCode, 200, gen.body);
  const token = gen.json().links[0].url.split('/').pop() as string;

  assert.equal(
    (await app.inject({ url: `/api/waiver-links/${token}` })).statusCode,
    401,
  );
  const view = await app.inject({
    url: `/api/waiver-links/${token}`,
    headers: { cookie },
  });
  assert.equal(view.statusCode, 200, view.body);
  assert.equal(view.json().waiver.waiver_id, 'WVR-1');
  assert.equal(view.json().canApprove, true);
});

test('approving the link signs the waiver', async (t) => {
  const f = await fixture(t);
  const sessions = new SessionStore();
  const app = buildServer(
    loadConfig({
      root: f.root,
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
      stateDir: f.stateDir,
    }),
    { sessions, waiverInvoke: fakeInvoke() },
  );
  const { id } = sessions.create({
    id: 'tp-1',
    name: '张三',
    email: null,
  });
  const cookie = `atd_session=${id}`;
  const gen = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/links',
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  const token = gen.json().links[0].url.split('/').pop() as string;
  const approve = await app.inject({
    method: 'POST',
    url: `/api/waiver-links/${token}/approve`,
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(approve.statusCode, 200, approve.body);
  assert.equal(approve.json().status, 'signed');
});

test('returns the sign failure reason in the 422 body', async (t) => {
  const f = await fixture(t);
  const sessions = new SessionStore();
  const app = buildServer(
    loadConfig({
      root: f.root,
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
      stateDir: f.stateDir,
    }),
    {
      sessions,
      waiverInvoke: fakeInvoke({
        signFail: new Error('批准人不能同时是设计者'),
      }),
    },
  );
  const { id } = sessions.create({
    id: 'tp-1',
    name: '张三',
    email: null,
  });
  const cookie = `atd_session=${id}`;
  const gen = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/links',
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  const token = gen.json().links[0].url.split('/').pop() as string;
  const approve = await app.inject({
    method: 'POST',
    url: `/api/waiver-links/${token}/approve`,
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(approve.statusCode, 422);
  const body = approve.json();
  assert.equal(body.error, 'sign_failed');
  assert.equal(body.message, '批准人不能同时是设计者');
});

test('token mode self-declared approval signs and runs G4', async (t) => {
  const f = await fixture(t);
  const app = buildServer(
    loadConfig({
      root: f.root,
      token: TOKEN,
      stateDir: f.stateDir,
    }),
    { waiverInvoke: fakeInvoke() },
  );
  const response = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/approve',
    headers: {
      'x-atd-token': TOKEN,
      'content-type': 'application/json',
    },
    payload: {
      approvers: [{ employee_id: 'E-001', name: '李四' }],
    },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.status, 'signed');
  assert.equal(body.waiver_id, 'WVR-1');
  assert.equal(body.gate.status, 'pass');
});

test('oauth mode rejects self-declared approval', async (t) => {
  const f = await fixture(t);
  const sessions = new SessionStore();
  const app = buildServer(
    loadConfig({
      root: f.root,
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
      stateDir: f.stateDir,
    }),
    { sessions, waiverInvoke: fakeInvoke() },
  );
  const { id } = sessions.create({
    id: 'tp-1',
    name: '张三',
    email: null,
  });
  const response = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/approve',
    headers: {
      cookie: `atd_session=${id}`,
      'content-type': 'application/json',
    },
    payload: {
      approvers: [{ employee_id: 'E-001', name: '李四' }],
    },
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error, 'self_approval_requires_token');
});

test('self-declared approval rejects a malformed approver body', async (t) => {
  const f = await fixture(t);
  const app = buildServer(
    loadConfig({
      root: f.root,
      token: TOKEN,
      stateDir: f.stateDir,
    }),
    { waiverInvoke: fakeInvoke() },
  );
  const response = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/approve',
    headers: {
      'x-atd-token': TOKEN,
      'content-type': 'application/json',
    },
    payload: {
      approvers: [{ employee_id: 'E-001' }],
    },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'invalid_body');
});

test('self-declared sign failure maps to 422', async (t) => {
  const f = await fixture(t);
  const app = buildServer(
    loadConfig({
      root: f.root,
      token: TOKEN,
      stateDir: f.stateDir,
    }),
    {
      waiverInvoke: fakeInvoke({
        signFail: new Error('批准人不能同时是设计者'),
      }),
    },
  );
  const response = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/approve',
    headers: {
      'x-atd-token': TOKEN,
      'content-type': 'application/json',
    },
    payload: {
      approvers: [{ employee_id: 'E-001', name: '李四' }],
    },
  });
  assert.equal(response.statusCode, 422);
  const body = response.json();
  assert.equal(body.error, 'sign_failed');
  assert.equal(body.message, '批准人不能同时是设计者');
});
