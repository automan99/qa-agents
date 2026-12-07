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

import { loadConfig } from '../src/config.js';
import { KeyedLock } from '../src/keyedLock.js';
import type { SessionUser } from '../src/sessions.js';
import type {
  GateCheckResult,
  WaiverToolInvoker,
} from '../src/toolPlane.js';
import { WaiverApprovalStore } from '../src/waiverApprovals.js';
import { WaiverLinkStore } from '../src/waiverLinks.js';
import {
  WaiverService,
  type WaiverServiceOptions,
} from '../src/waiverService.js';
import { TOKEN } from './helpers.js';

interface SpyState {
  approveFail: Error | null;
  gateResult: GateCheckResult;
  approveCalls: Array<{ runDir: string; input: string; operator: string }>;
  coverageCalls: string[];
  gateCalls: string[];
  signedCalls: string[];
}

function spy(): {
  invoke: WaiverToolInvoker;
  state: SpyState;
  onSigned: (runDir: string) => void;
} {
  const state: SpyState = {
    approveFail: null,
    gateResult: {
      gate: 'G4',
      status: 'pass',
      blockers: [],
      warnings: [],
    },
    approveCalls: [],
    coverageCalls: [],
    gateCalls: [],
    signedCalls: [],
  };
  const invoke: WaiverToolInvoker = {
    async approveWaiver(runDir, input, operator) {
      state.approveCalls.push({ runDir, input, operator });
      if (state.approveFail) {
        throw state.approveFail;
      }
      await mkdir(join(runDir, 'artifacts'), { recursive: true });
      await writeFile(
        join(runDir, 'artifacts', 'coverage-waiver.json'),
        JSON.stringify({ waivers: [{ waiver_id: 'WVR-1' }] }),
        'utf8',
      );
      return { waivers: ['WVR-1'] };
    },
    async checkCoverage(runDir) {
      state.coverageCalls.push(runDir);
      return { summary: {}, metrics: {}, gaps: [] };
    },
    async checkGate(runDir, gate) {
      state.gateCalls.push(gate);
      return state.gateResult;
    },
  };
  return {
    invoke,
    state,
    onSigned: (runDir: string) => {
      state.signedCalls.push(runDir);
    },
  };
}

async function fixture(
  t: { after: (fn: () => void | Promise<void>) => void },
  state: SpyState,
  invoke: WaiverToolInvoker,
  onSigned: (runDir: string) => void,
): Promise<{ runDir: string; deps: WaiverServiceOptions }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-waiver-approve-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runDir = join(root, 'run');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  const expiresAt = new Date(
    Date.now() + 20 * 86_400_000,
  ).toISOString();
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
        {
          waiver_id: 'WVR-3',
          obligation_id: 'OBL-3',
          risk_level: 'HIGH',
          expires_at: expiresAt,
        },
      ],
    }),
    'utf8',
  );
  const stateDir = join(root, 'state');
  const deps: WaiverServiceOptions = {
    config: loadConfig({
      token: TOKEN,
      authMode: 'oauth',
      publicUrl: 'https://atd.example.com',
      stateDir,
    }),
    links: new WaiverLinkStore(stateDir),
    approvals: new WaiverApprovalStore(stateDir),
    lock: new KeyedLock(),
    invoke,
    onSigned,
  };
  return { runDir, deps };
}

function actor() {
  return { id: 'tp-1', name: '张三' };
}

function approver(name: string): SessionUser {
  return {
    id: name === '李四' ? 'tp-2' : 'tp-3',
    name,
    email: null,
  };
}

const META = { ip: '10.0.0.1', userAgent: 'test-agent' };

test('HIGH waiver signs on first approval and runs check-coverage + G4', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = new WaiverService(deps);
  const link = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-1',
    actor(),
  );
  const token = link.links[0].url.split('/').pop() as string;
  const result = await service.approveLink(
    token,
    approver('李四'),
    META,
  );
  assert.equal(result.status, 'signed');
  assert.equal(s.state.approveCalls[0].operator, '李四');
  const derived = JSON.parse(
    await readFile(s.state.approveCalls[0].input, 'utf8'),
  ) as { approved_by: string[] };
  assert.deepEqual(derived.approved_by, ['李四']);
  assert.equal(s.state.coverageCalls.length, 1);
  assert.equal(s.state.gateCalls.length, 1);
  assert.equal(s.state.signedCalls.length, 1);
});

test('CRITICAL first approval is pending; same user second time is 409', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = new WaiverService(deps);
  const link = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-2',
    actor(),
  );
  assert.equal(link.links.length, 2);
  const firstToken = link.links[0].url.split('/').pop() as string;
  const secondToken = link.links[1].url.split('/').pop() as string;
  const first = await service.approveLink(
    firstToken,
    approver('李四'),
    META,
  );
  assert.equal(first.status, 'pending_approval');
  await assert.rejects(
    () => service.approveLink(secondToken, approver('李四'), META),
    /duplicate_approver/,
  );
  const second = await service.approveLink(
    secondToken,
    approver('王五'),
    META,
  );
  assert.equal(second.status, 'signed');
  const derived = JSON.parse(
    await readFile(s.state.approveCalls[0].input, 'utf8'),
  ) as { approved_by: string[] };
  assert.deepEqual(derived.approved_by, ['李四', '王五']);
});

test('sign failure keeps approvals and sets error; reset recovers', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = new WaiverService(deps);
  const link = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-1',
    actor(),
  );
  const token = link.links[0].url.split('/').pop() as string;
  s.state.approveFail = new Error('批准人不能同时是设计者');
  const result = await service.approveLink(
    token,
    approver('张三'),
    META,
  );
  assert.equal(result.status, 'sign_failed');
  const record = await service.getApproval(runDir, 'WVR-1');
  assert.equal(record.status, 'error');
  assert.equal(record.approvals.length, 1);
  await service.resetApprovals(runDir, 'WVR-1', actor());
  assert.equal(
    (await service.getApproval(runDir, 'WVR-1')).status,
    'none',
  );
});

test('G4 failure returns signed_gate_failed but keeps the signature', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = new WaiverService(deps);
  s.state.gateResult = {
    gate: 'G4',
    status: 'fail',
    blockers: ['A8 stale'],
    warnings: [],
  };
  const link = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-1',
    actor(),
  );
  const token = link.links[0].url.split('/').pop() as string;
  const result = await service.approveLink(
    token,
    approver('李四'),
    META,
  );
  assert.equal(result.status, 'signed_gate_failed');
  assert.ok(
    existsSync(join(runDir, 'artifacts', 'coverage-waiver.json')),
  );
});

test('serializes signing across different waivers in one run', async (t) => {
  const s = spy();
  let active = 0;
  let maxActive = 0;
  const original = s.invoke.approveWaiver;
  s.invoke.approveWaiver = async (runDir, inputFile, operator) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 30));
    active -= 1;
    return original(runDir, inputFile, operator);
  };
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = new WaiverService(deps);
  const first = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-1',
    actor(),
  );
  const second = await service.generateLinks(
    runDir,
    'P1',
    'RUN-1',
    'WVR-3',
    actor(),
  );
  const firstToken = first.links[0].url.split('/').pop() as string;
  const secondToken = second.links[0].url.split('/').pop() as string;
  await Promise.all([
    service.approveLink(firstToken, approver('李四'), META),
    service.approveLink(secondToken, approver('王五'), META),
  ]);
  assert.equal(maxActive, 1);
});

interface SelfApprover {
  employee_id: string;
  name: string;
}

type SelfApproveResult =
  | {
      status: 'signed';
      waiver_id: string;
      coverage: unknown;
      gate: GateCheckResult;
    }
  | {
      status: 'signed_gate_failed';
      waiver_id: string;
      coverage: unknown;
      gate: GateCheckResult;
    }
  | {
      status: 'signed_coverage_failed';
      waiver_id: string;
      coverage_error: string;
    }
  | { status: 'sign_failed'; error: string };

interface SelfApprovalService {
  approveSelfDeclared(
    runDir: string,
    waiverId: string,
    approvers: SelfApprover[],
    meta: { ip: string; userAgent: string },
    note?: string | null,
  ): Promise<SelfApproveResult>;
}

function selfService(deps: WaiverServiceOptions): SelfApprovalService {
  return new WaiverService(deps) as unknown as SelfApprovalService;
}

async function auditEvents(
  runDir: string,
): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(
    join(runDir, 'waiver-approvals.jsonl'),
    'utf8',
  );
  return text
    .trim()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

test('self-declared HIGH approval signs with employee identity and audits it', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = selfService(deps);
  const result = await service.approveSelfDeclared(
    runDir,
    'WVR-1',
    [{ employee_id: 'E-001', name: '李四' }],
    META,
    '已与产品负责人确认',
  );
  assert.equal(result.status, 'signed');
  assert.equal(s.state.approveCalls.length, 1);
  assert.equal(s.state.approveCalls[0].operator, '李四');
  const derived = JSON.parse(
    await readFile(s.state.approveCalls[0].input, 'utf8'),
  ) as { approved_by: string[]; approved_at: string };
  assert.deepEqual(derived.approved_by, ['李四']);
  assert.equal(typeof derived.approved_at, 'string');
  assert.equal(s.state.coverageCalls.length, 1);
  assert.equal(s.state.gateCalls.length, 1);
  assert.equal(s.state.signedCalls.length, 1);

  const audit = await auditEvents(runDir);
  const approved = audit.find((event) => event.action === 'approved');
  assert.ok(approved);
  assert.deepEqual(approved.actor, {
    provider: 'self_declared',
    id: 'E-001',
    name: '李四',
  });
  assert.equal(approved.verified, false);
  assert.equal(approved.note, '已与产品负责人确认');
  assert.ok(audit.some((event) => event.action === 'sign_attempted'));
  assert.ok(audit.some((event) => event.action === 'signed'));
});

test('self-declared CRITICAL requires two distinct approvers', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = selfService(deps);

  await assert.rejects(
    () =>
      service.approveSelfDeclared(
        runDir,
        'WVR-2',
        [{ employee_id: 'E-1', name: '李四' }],
        META,
      ),
    /需要 2 名审批人/,
  );
  await assert.rejects(
    () =>
      service.approveSelfDeclared(
        runDir,
        'WVR-2',
        [
          { employee_id: 'E-1', name: '李四' },
          { employee_id: 'E-2', name: '李四' },
        ],
        META,
      ),
    /duplicate_approver/,
  );

  const result = await service.approveSelfDeclared(
    runDir,
    'WVR-2',
    [
      { employee_id: 'E-1', name: '李四' },
      { employee_id: 'E-2', name: '王五' },
    ],
    META,
  );
  assert.equal(result.status, 'signed');
  const derived = JSON.parse(
    await readFile(s.state.approveCalls[0].input, 'utf8'),
  ) as { approved_by: string[] };
  assert.deepEqual(derived.approved_by, ['李四', '王五']);
});

test('self-declared approval rejects empty fields and signed waivers', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = selfService(deps);

  await assert.rejects(
    () =>
      service.approveSelfDeclared(
        runDir,
        'WVR-1',
        [{ employee_id: ' ', name: '李四' }],
        META,
      ),
    /工号/,
  );
  await assert.rejects(
    () =>
      service.approveSelfDeclared(
        runDir,
        'WVR-1',
        [{ employee_id: 'E-1', name: ' ' }],
        META,
      ),
    /姓名/,
  );

  await service.approveSelfDeclared(
    runDir,
    'WVR-1',
    [{ employee_id: 'E-1', name: '李四' }],
    META,
  );
  await assert.rejects(
    () =>
      service.approveSelfDeclared(
        runDir,
        'WVR-1',
        [{ employee_id: 'E-1', name: '李四' }],
        META,
      ),
    /waiver_signed/,
  );
});

test('self-declared sign failure is reported and audited', async (t) => {
  const s = spy();
  const { runDir, deps } = await fixture(
    t,
    s.state,
    s.invoke,
    s.onSigned,
  );
  const service = selfService(deps);
  s.state.approveFail = new Error('批准人不能同时是设计者');

  const result = await service.approveSelfDeclared(
    runDir,
    'WVR-1',
    [{ employee_id: 'E-1', name: '李四' }],
    META,
  );
  assert.equal(result.status, 'sign_failed');
  assert.match(result.error, /设计者/);
  const audit = await auditEvents(runDir);
  const failed = audit.find(
    (event) => event.action === 'sign_failed',
  );
  assert.ok(failed);
  assert.match(String(failed.error), /设计者/);
});
