import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { KeyedLock } from '../src/keyedLock.js';
import { WaiverLinkStore } from '../src/waiverLinks.js';
import { WaiverApprovalStore } from '../src/waiverApprovals.js';
import type { SessionUser } from '../src/sessions.js';

async function stateDir(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'atd-waiver-links-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function input(dir: string, overrides: Record<string, unknown> = {}) {
  return {
    waiverId: 'WVR-1',
    projectId: 'P1',
    runId: 'RUN-1',
    runDir: join(dir, 'run'),
    createdBy: { id: 'tp-1', name: '张三' },
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  };
}

function approver(): SessionUser {
  return { id: 'tp-2', name: '李四', email: null };
}

function approval(tpUserId: string) {
  return {
    tp_user_id: tpUserId,
    tp_user_name: tpUserId,
    at: new Date().toISOString(),
    link_id: 'sha256:x',
  };
}

test('createLinks never stores the raw token and is single-use', async (t) => {
  const dir = await stateDir(t);
  const store = new WaiverLinkStore(dir);
  const [{ token, record }] = await store.createLinks(input(dir), 1);
  const file = await readFile(
    join(dir, 'waiver-links', record.link_id.slice(7) + '.json'),
    'utf8',
  );
  assert.ok(!file.includes(token));
  assert.equal((await store.findByToken(token))?.status, 'active');
  await store.useLink(token, approver());
  assert.equal((await store.findByToken(token))?.status, 'used');
  await assert.rejects(() => store.useLink(token, approver()), /link_used/);
});

test('createLinks revokes previous unused links', async (t) => {
  const dir = await stateDir(t);
  const store = new WaiverLinkStore(dir);
  const first = await store.createLinks(input(dir), 1);
  await store.createLinks(input(dir), 1);
  assert.equal((await store.findByToken(first[0].token))?.status, 'revoked');
});

test('expired links are reported as expired and cannot be used', async (t) => {
  const dir = await stateDir(t);
  const store = new WaiverLinkStore(dir);
  const [{ token }] = await store.createLinks(
    input(dir, { expiresAt: new Date(Date.now() - 1_000).toISOString() }),
    1,
  );
  assert.equal((await store.findByToken(token))?.status, 'expired');
  await assert.rejects(() => store.useLink(token, approver()), /link_expired/);
});

test('approval store rejects the same TP user twice', async (t) => {
  const dir = await stateDir(t);
  const store = new WaiverApprovalStore(dir);
  const runDir = join(dir, 'run');
  await store.addApproval(runDir, 'WVR-1', 2, approval('tp-1'));
  await assert.rejects(
    () => store.addApproval(runDir, 'WVR-1', 2, approval('tp-1')),
    /duplicate_approver/,
  );
});

test('approval store resets to none', async (t) => {
  const dir = await stateDir(t);
  const store = new WaiverApprovalStore(dir);
  const runDir = join(dir, 'run');
  await store.addApproval(runDir, 'WVR-1', 1, approval('tp-1'));
  await store.markError(runDir, 'WVR-1', 1, 'sign failed');
  assert.equal((await store.get(runDir, 'WVR-1', 1)).status, 'error');
  await store.reset(runDir, 'WVR-1', 1);
  const record = await store.get(runDir, 'WVR-1', 1);
  assert.equal(record.status, 'none');
  assert.deepEqual(record.approvals, []);
});

test('KeyedLock serializes work with the same key', async () => {
  const lock = new KeyedLock();
  const order: string[] = [];
  const first = lock.run('k', async () => {
    order.push('a-start');
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push('a-end');
  });
  const second = lock.run('k', async () => {
    order.push('b-start');
    order.push('b-end');
  });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
});
