import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { GateWatcher } from '../src/gateWatcher.js';
import type { OAuthClient } from '../src/oauth.js';
import { SessionStore } from '../src/sessions.js';
import type { WaiverToolInvoker } from '../src/toolPlane.js';
import { TOKEN } from './helpers.js';

class FakeOAuthClient implements OAuthClient {
  authorizationUrl({
    state,
    redirectUri,
  }: {
    state: string;
    redirectUri: string;
  }): string {
    return `${redirectUri}?state=${state}`;
  }
  async exchangeCode(): Promise<{ accessToken: string }> {
    return { accessToken: 'at' };
  }
  async fetchUser() {
    return { id: 'tp-1', name: '张三', email: null };
  }
}

test('login -> generate link -> approve -> signed -> watcher rerun G4', async (t) => {
  const productRoot = await mkdtemp(join(tmpdir(), 'atd-waiver-e2e-'));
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
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":1}',
    'utf8',
  );

  const counts = { coverage: 0, gate: 0 };
  const invoke: WaiverToolInvoker = {
    async approveWaiver(target) {
      await writeFile(
        join(target, 'artifacts', 'coverage-waiver.json'),
        JSON.stringify({ waivers: [{ waiver_id: 'WVR-1' }] }),
        'utf8',
      );
      return { waivers: ['WVR-1'] };
    },
    async checkCoverage() {
      counts.coverage += 1;
      return { summary: {}, metrics: {}, gaps: [] };
    },
    async checkGate(target, gate) {
      counts.gate += 1;
      const result = {
        gate,
        status: 'pass',
        blockers: [],
        warnings: [],
      };
      await mkdir(join(target, 'gates'), { recursive: true });
      await writeFile(
        join(target, 'gates', `${gate}.json`),
        JSON.stringify(result),
        'utf8',
      );
      return result;
    },
  };

  const config = loadConfig({
    root,
    token: TOKEN,
    authMode: 'oauth',
    publicUrl: 'https://atd.example.com',
    stateDir: join(productRoot, 'state'),
  });
  const sessions = new SessionStore();
  const watcher = new GateWatcher({
    config,
    invoke,
    intervalMs: 1000,
  });
  const app = buildServer(config, {
    sessions,
    oauthClient: new FakeOAuthClient(),
    waiverInvoke: invoke,
    gateWatcher: watcher,
  });

  const login = await app.inject({
    url: '/api/auth/login?return_to=/waiver/tok',
  });
  const state = new URL(
    login.headers.location as string,
  ).searchParams.get('state');
  assert.ok(state);
  const callback = await app.inject({
    url: `/api/auth/callback?code=c&state=${state}`,
  });
  assert.equal(callback.statusCode, 302);
  const cookie = String(callback.headers['set-cookie']);

  const generated = await app.inject({
    method: 'POST',
    url: '/api/runs/P1/RUN-1/waivers/WVR-1/links',
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(generated.statusCode, 200, generated.body);
  const token = generated.json().links[0].url.split('/').pop() as string;

  const approved = await app.inject({
    method: 'POST',
    url: `/api/waiver-links/${token}/approve`,
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(approved.json().status, 'signed');

  assert.ok(
    existsSync(join(runDir, 'artifacts', 'coverage-waiver.json')),
  );
  assert.ok(existsSync(join(runDir, 'gates', 'G4.json')));
  const audit = await readFile(
    join(runDir, 'waiver-approvals.jsonl'),
    'utf8',
  );
  assert.match(audit, /"action":"signed"/);

  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":2}',
    'utf8',
  );
  await watcher.tick();
  assert.equal(counts.gate, 2);
  assert.equal(counts.coverage, 2);

  await app.close();
});
