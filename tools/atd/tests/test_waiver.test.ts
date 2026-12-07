import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  MISSING_KEY_MESSAGE,
  createWaiver,
  verifyWaiver,
  waiverDigest,
} from '../waiver.js';
import { runCli, tempDir } from './helpers.js';

type Obj = Record<string, any>;

const _NOW_MS = Math.floor(Date.now() / 1000) * 1000;
const NOW = isoSeconds(_NOW_MS);

function isoSeconds(milliseconds: number): string {
  return new Date(milliseconds).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function ts(days: number): string {
  return isoSeconds(_NOW_MS + days * 86_400_000);
}

function ledger(risk = 'HIGH', status = 'pending'): Obj {
  return {
    obligations: [
      {
        obligation_id: 'COB-1',
        risk_level: risk,
        status,
      },
    ],
    summary: {},
    gaps: [],
  };
}

function request(overrides: Obj = {}): Obj {
  const data: Obj = {
    waiver_id: 'WVR-1',
    obligation_id: 'COB-1',
    risk_level: 'HIGH',
    reason_code: 'environment_unavailable',
    rationale: 'no env',
    residual_risk: 'timeout unverified',
    residual_risk_owner: 'owner@example.com',
    compensating_verification: [
      {
        type: 'contract_test',
        description: 'mapping',
        evidence_ref: 'TC-1',
      },
    ],
    remediation_plan: { description: 'add env', target_date: '2027-01-01' },
    approved_by: ['qa@example.com'],
    approved_at: NOW,
    expires_at: ts(30),
  };
  return { ...data, ...overrides };
}

test('missing residual owner is rejected', () => {
  assert.throws(
    () => createWaiver(request({ residual_risk_owner: '' }), ledger(), {
      key: 'k',
      now: NOW,
    }),
    { name: 'ValueError' },
  );
});

test('critical requires two approvers and short expiry', () => {
  assert.throws(
    () =>
      createWaiver(request({ risk_level: 'CRITICAL' }), ledger('CRITICAL'), {
        key: 'k',
        now: NOW,
      }),
    { name: 'ValueError' },
  );
});

test('signed waiver verifies', () => {
  const waiver = createWaiver(request(), ledger(), { key: 'k', now: NOW });
  assert.deepEqual(verifyWaiver(waiver, ledger(), { key: 'k', now: NOW }), []);
});

test('tampered digest fails', () => {
  const waiver = createWaiver(request(), ledger(), { key: 'k', now: NOW });
  const other = { obligations: [{ obligation_id: 'COB-2' }], summary: {} };
  assert.ok(verifyWaiver(waiver, other, { key: 'k', now: NOW }).length > 0);
});

test('waiver digest is order independent', () => {
  const first = {
    obligations: [
      { obligation_id: 'A', status: 'pending', risk_level: 'HIGH' },
      { obligation_id: 'B', status: 'covered', risk_level: 'LOW' },
    ],
  };
  const second = { obligations: [...first.obligations].reverse() };
  assert.equal(waiverDigest(first), waiverDigest(second));
  assert.notEqual(waiverDigest(first), waiverDigest({ obligations: [] }));
});

test('expiry cap rejects HIGH beyond 30 days', () => {
  assert.throws(
    () => createWaiver(request({ expires_at: ts(31) }), ledger(), { key: 'k' }),
    { name: 'ValueError' },
  );
});

test('critical cap is 14 days', () => {
  const waiver = createWaiver(
    request({
      risk_level: 'CRITICAL',
      approved_by: ['qa@example.com', 'release@example.com'],
      expires_at: ts(14),
    }),
    ledger('CRITICAL'),
    { key: 'k', now: NOW },
  );
  assert.deepEqual(
    verifyWaiver(waiver, ledger('CRITICAL'), { key: 'k', now: NOW }),
    [],
  );
  assert.throws(
    () =>
      createWaiver(
        request({
          risk_level: 'CRITICAL',
          approved_by: ['qa@example.com', 'release@example.com'],
          expires_at: ts(15),
        }),
        ledger('CRITICAL'),
        { key: 'k' },
      ),
    { name: 'ValueError' },
  );
});

test('owner cannot approve', () => {
  assert.throws(
    () =>
      createWaiver(request({ approved_by: ['owner@example.com'] }), ledger(), {
        key: 'k',
      }),
    { name: 'ValueError' },
  );
});

test('designer cannot approve', () => {
  assert.throws(
    () =>
      createWaiver(request({ designed_by: 'qa@example.com' }), ledger(), {
        key: 'k',
      }),
    { name: 'ValueError' },
  );
});

test('tampered signature fails', () => {
  const waiver = createWaiver(request(), ledger(), { key: 'k', now: NOW });
  waiver['approved_by'] = ['other@example.com'];
  assert.ok(verifyWaiver(waiver, ledger(), { key: 'k', now: NOW }).length > 0);
});

test('missing key cannot verify signature', () => {
  const waiver = createWaiver(request(), ledger(), { key: 'k', now: NOW });
  const errors = verifyWaiver(waiver, ledger(), { key: null });
  assert.ok(errors.includes(MISSING_KEY_MESSAGE));
});

test('expired waiver fails', () => {
  const waiver = createWaiver(
    request({
      approved_at: '2020-01-01T00:00:00Z',
      expires_at: '2020-01-15T00:00:00Z',
    }),
    ledger(),
    { key: 'k', now: '2020-01-01T00:00:00Z' },
  );
  assert.ok(
    verifyWaiver(waiver, ledger(), {
      key: 'k',
      now: '2020-02-01T00:00:00Z',
    }).length > 0,
  );
});

test('compensating verification needs reference', () => {
  assert.throws(
    () =>
      createWaiver(
        request({
          compensating_verification: [
            { type: 'contract_test', description: 'mapping' },
          ],
        }),
        ledger(),
        { key: 'k', now: NOW },
      ),
    { name: 'ValueError' },
  );
});

/* ------------------------------------------------------------------ */
/* approve-waiver CLI（依赖 W5 的 cli.ts；缺失时这些用例会失败）        */
/* ------------------------------------------------------------------ */

function runDir(root: string): string {
  const run = join(root, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      ...ledger(),
    }),
    'utf8',
  );
  return run;
}

test('missing key writes nothing', async (t) => {
  const temp = await tempDir(t);
  const run = runDir(temp.path);
  const requestPath = join(temp.path, 'request.json');
  writeFileSync(requestPath, JSON.stringify(request()), 'utf8');
  const result = await runCli(
    ['approve-waiver', '--run-dir', run, '--input', requestPath],
    { env: { ATD_LEDGER_KEY: '' } },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.equal(existsSync(join(run, 'artifacts', 'coverage-waiver.json')), false);
});

test('writes signed coverage waiver', async (t) => {
  const temp = await tempDir(t);
  const run = runDir(temp.path);
  const requestPath = join(temp.path, 'request.json');
  writeFileSync(requestPath, JSON.stringify(request()), 'utf8');
  const result = await runCli(
    ['approve-waiver', '--run-dir', run, '--input', requestPath],
    { env: { ATD_LEDGER_KEY: 'operator-key' } },
  );
  assert.equal(result.status, 0, result.stderr);
  const output = join(run, 'artifacts', 'coverage-waiver.json');
  assert.equal(existsSync(output), true);
  const artifact = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(artifact['artifact_type'], 'coverage_waiver');
  assert.deepEqual(
    verifyWaiver(artifact['waivers'][0], ledger(), {
      key: 'operator-key',
      now: NOW,
    }),
    [],
  );
});

test('accepts --json for operator tooling', async (t) => {
  const temp = await tempDir(t);
  const run = runDir(temp.path);
  const requestPath = join(temp.path, 'request.json');
  writeFileSync(requestPath, JSON.stringify(request()), 'utf8');
  const result = await runCli(
    ['approve-waiver', '--run-dir', run, '--input', requestPath, '--json'],
    { env: { ATD_LEDGER_KEY: 'operator-key' } },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    waivers: ['WVR-1'],
    total: 1,
  });
  const artifact = JSON.parse(
    readFileSync(join(run, 'artifacts', 'coverage-waiver.json'), 'utf8'),
  );
  assert.equal(artifact['artifact_type'], 'coverage_waiver');
});

test('invalid request writes nothing', async (t) => {
  const temp = await tempDir(t);
  const run = runDir(temp.path);
  const requestPath = join(temp.path, 'request.json');
  writeFileSync(
    requestPath,
    JSON.stringify(request({ residual_risk_owner: '' })),
    'utf8',
  );
  const result = await runCli(
    ['approve-waiver', '--run-dir', run, '--input', requestPath],
    { env: { ATD_LEDGER_KEY: 'operator-key' } },
  );
  assert.equal(result.status, 1);
  assert.equal(existsSync(join(run, 'artifacts', 'coverage-waiver.json')), false);
});

test('two invocations preserve waiver registry', async (t) => {
  const temp = await tempDir(t);
  const run = runDir(temp.path);
  const env = { env: { ATD_LEDGER_KEY: 'operator-key' } };
  const first = join(temp.path, 'first.json');
  writeFileSync(first, JSON.stringify(request()), 'utf8');
  const second = join(temp.path, 'second.json');
  writeFileSync(second, JSON.stringify(request({ waiver_id: 'WVR-2' })), 'utf8');
  for (const path of [first, second]) {
    const result = await runCli(
      ['approve-waiver', '--run-dir', run, '--input', path],
      env,
    );
    assert.equal(result.status, 0, result.stderr);
  }
  let artifact = JSON.parse(
    readFileSync(join(run, 'artifacts', 'coverage-waiver.json'), 'utf8'),
  );
  assert.deepEqual(
    artifact['waivers'].map((row: Obj) => row['waiver_id']),
    ['WVR-1', 'WVR-2'],
  );
  assert.equal(artifact['version'], 2);

  const duplicate = await runCli(
    ['approve-waiver', '--run-dir', run, '--input', first],
    env,
  );
  assert.equal(duplicate.status, 1);
  artifact = JSON.parse(
    readFileSync(join(run, 'artifacts', 'coverage-waiver.json'), 'utf8'),
  );
  assert.deepEqual(
    artifact['waivers'].map((row: Obj) => row['waiver_id']),
    ['WVR-1', 'WVR-2'],
  );
});
