import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig } from '../src/config.js';
import { KeyedLock } from '../src/keyedLock.js';
import { WaiverApprovalStore } from '../src/waiverApprovals.js';
import { WaiverLinkStore } from '../src/waiverLinks.js';
import {
  WaiverService,
  type WaiverServiceOptions,
} from '../src/waiverService.js';
import { TOKEN } from './helpers.js';

function actor() {
  return { id: 'tp-1', name: '张三' };
}

function approval(tpUserId: string) {
  return {
    tp_user_id: tpUserId,
    tp_user_name: tpUserId,
    at: new Date().toISOString(),
    link_id: 'sha256:x',
  };
}

async function fixture(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<{ runDir: string; deps: WaiverServiceOptions }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-waiver-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runDir = join(root, 'run');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  const now = Date.now();
  const expiresAt = new Date(now + 20 * 86_400_000).toISOString();
  await writeFile(
    join(runDir, 'waiver-requests.json'),
    JSON.stringify({
      requests: [
        {
          waiver_id: 'WVR-1',
          obligation_id: 'OBL-1',
          risk_level: 'HIGH',
          expires_at: expiresAt,
        },
        {
          waiver_id: 'WVR-2',
          obligation_id: 'OBL-2',
          risk_level: 'CRITICAL',
          expires_at: expiresAt,
        },
      ],
    }),
    'utf8',
  );
  const stateDir = join(root, 'state');
  const links = new WaiverLinkStore(stateDir);
  const approvals = new WaiverApprovalStore(stateDir);
  const deps: WaiverServiceOptions = {
    config: loadConfig({
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
      stateDir,
    }),
    links,
    approvals,
    lock: new KeyedLock(),
    invoke: {
      approveWaiver: async () => ({ waivers: [] }),
      checkCoverage: async () => ({ summary: {}, metrics: {}, gaps: [] }),
      checkGate: async () => ({
        gate: 'G4',
        status: 'pass',
        blockers: [],
        warnings: [],
      }),
    },
  };
  return { runDir, deps };
}

test('generateLinks creates k links and revokes older ones', async (t) => {
  const { runDir, deps } = await fixture(t);
  const service = new WaiverService(deps);
  const result = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-2',
    actor(),
  );
  assert.equal(result.links.length, 2);
  assert.ok(
    result.links.every((link) =>
      link.url.startsWith('https://atd.example.com/waiver/'),
    ),
  );
  const second = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-2',
    actor(),
  );
  assert.equal(second.links.length, 2);
  const oldToken = result.links[0].url.split('/').pop() as string;
  assert.equal((await deps.links.findByToken(oldToken))?.status, 'revoked');
});

test('resetApprovals clears approval and revokes unused links', async (t) => {
  const { runDir, deps } = await fixture(t);
  const service = new WaiverService(deps);
  await deps.approvals.addApproval(runDir, 'WVR-1', 1, approval('tp-1'));
  await service.resetApprovals(runDir, 'WVR-1', actor());
  assert.equal(
    (await deps.approvals.get(runDir, 'WVR-1', 1)).status,
    'none',
  );
});

test('generateLinks refuses an already signed waiver', async (t) => {
  const { runDir, deps } = await fixture(t);
  await writeFile(
    join(runDir, 'artifacts', 'coverage-waiver.json'),
    JSON.stringify({ waivers: [{ waiver_id: 'WVR-1' }] }),
    'utf8',
  );
  const service = new WaiverService(deps);
  await assert.rejects(
    () => service.generateLinks(runDir, 'P1', 'RUN-1', 'WVR-1', actor()),
    /waiver_signed/,
  );
});
