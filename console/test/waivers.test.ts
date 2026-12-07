import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { waiverView } from '../src/runWaivers.js';
import { TOKEN } from './helpers.js';

const auth = { 'x-atd-token': TOKEN };

async function fixture(options: { requests?: boolean; signed?: boolean } = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-waivers-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-06T00:00:00Z',
      phases: { A8: { status: 'passed' } },
      gates: { G4: 'fail' },
    }),
  );
  if (options.requests !== false) {
    await writeFile(
      join(runDir, 'waiver-requests.json'),
      JSON.stringify({
        requests: [
          {
            waiver_id: 'WVR-1',
            obligation_id: 'OBL-1',
            risk_level: 'HIGH',
            reason_code: 'other',
            rationale: '来源未声明容量',
            residual_risk: '生产可能无上限',
            residual_risk_owner: '业务负责人',
            compensating_verification: [
              {
                type: 'manual_verification',
                description: '需求评审确认',
                schedule: '上线前',
              },
            ],
            remediation_plan: {
              description: '后续补充',
              target_date: '2027-01-01',
            },
            approved_by: ['产品负责人'],
            expires_at: '2099-01-01',
          },
          {
            waiver_id: 'WVR-2',
            obligation_id: 'OBL-2',
            risk_level: 'CRITICAL',
            reason_code: 'other',
            rationale: '安全边界未定义',
            residual_risk: '存在越权风险',
            residual_risk_owner: '产品负责人',
            compensating_verification: [],
            remediation_plan: null,
            approved_by: ['产品负责人'],
            expires_at: '2020-01-01',
          },
        ],
      }),
    );
  }
  await writeFile(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      obligations: [
        {
          obligation_id: 'OBL-1',
          risk_level: 'HIGH',
          status: 'not_applicable_proposed',
          coverage_item: '容量上限',
          question: '缺少容量声明',
          disposition: { rationale: '来源未声明容量' },
        },
        {
          obligation_id: 'OBL-2',
          risk_level: 'CRITICAL',
          status: 'not_applicable_proposed',
          coverage_item: '越权访问',
          question: '缺少权限声明',
          disposition: { rationale: '来源未定义权限' },
        },
        {
          obligation_id: 'OBL-3',
          risk_level: 'MEDIUM',
          status: 'not_applicable_proposed',
          coverage_item: '审计留存',
          question: '缺少留存周期',
          disposition: { rationale: '由独立评审确认' },
        },
        {
          obligation_id: 'OBL-4',
          risk_level: 'HIGH',
          status: 'covered',
          coverage_item: '普通功能',
        },
      ],
      summary: {
        total: 4,
        covered: 1,
        not_applicable_proposed: 3,
        not_applicable: 0,
        waived: 0,
        uncovered: 0,
        pending: 0,
        stale: 0,
      },
    }),
  );
  if (options.signed !== false) {
    await writeFile(
      join(runDir, 'artifacts', 'coverage-waiver.json'),
      JSON.stringify({
        artifact_type: 'coverage_waiver',
        created_at: '2026-12-06T10:00:00Z',
        waivers: [{ waiver_id: 'WVR-1' }],
      }),
    );
  }
  return root;
}

test('waiver view summarizes requests, ledger, checks, and signing command', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/waivers',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();

  assert.equal(body.exists, true);
  assert.equal(body.requests.length, 2);
  assert.equal(body.requests[0].waiver_id, 'WVR-1');
  assert.equal(body.requests[0].signed, true);
  assert.equal(body.requests[1].signed, false);
  assert.deepEqual(body.counts, {
    total: 2,
    signed: 1,
    pending: 1,
    byRisk: { HIGH: 1, CRITICAL: 1 },
  });

  assert.equal(body.ledger.total, 4);
  assert.equal(body.ledger.covered, 1);
  assert.equal(body.ledger.notApplicableProposed, 3);
  assert.deepEqual(
    body.reviewOnly.map((item: { obligationId: string }) => item.obligationId),
    ['OBL-3'],
  );

  const checks = body.checks as Array<{ id: string; waiverIds: string[] }>;
  const byId = new Map(checks.map((check) => [check.id, check]));
  assert.ok(byId.has('expired'));
  assert.deepEqual(byId.get('expired')?.waiverIds, ['WVR-2']);
  assert.deepEqual(byId.get('critical_approvers')?.waiverIds, ['WVR-2']);
  assert.deepEqual(byId.get('owner_approver')?.waiverIds, ['WVR-2']);

  assert.equal(body.signed.exists, true);
  assert.equal(body.signed.total, 1);
  assert.deepEqual(body.signed.waiverIds, ['WVR-1']);
  assert.equal(body.signed.signedAt, '2026-12-06T10:00:00Z');

  assert.equal(body.command.cwd, dirname(root));
  assert.ok(
    body.command.lines.some((line: string) => line.includes('approve-waiver')),
  );
  assert.ok(
    body.command.lines.some((line: string) =>
      line.includes('check-gate --gate G4'),
    ),
  );
  assert.ok(
    body.command.lines.some((line: string) =>
      line.includes('ATD_LEDGER_KEY="<'),
    ),
  );
  assert.ok(
    body.command.notes.some((note: string) =>
      note.includes('录入工号与姓名'),
    ),
  );
  await app.close();
});

test('waiver view never includes the ledger key value', async () => {
  const root = await fixture();
  const previous = process.env.ATD_LEDGER_KEY;
  process.env.ATD_LEDGER_KEY = 'super-secret-key';
  try {
    const app = buildServer(loadConfig({ root, token: TOKEN }));
    const response = await app.inject({
      url: '/api/runs/P1/RUN-1/waivers',
      headers: auth,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.includes('super-secret-key'), false);
    await app.close();
  } finally {
    if (previous === undefined) {
      delete process.env.ATD_LEDGER_KEY;
    } else {
      process.env.ATD_LEDGER_KEY = previous;
    }
  }
});

test('waiver view reports an empty state when no waiver files exist', async () => {
  const root = await fixture({ requests: false, signed: false });
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/waivers',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.exists, false);
  assert.deepEqual(body.requests, []);
  assert.deepEqual(body.counts, {
    total: 0,
    signed: 0,
    pending: 0,
    byRisk: {},
  });
  assert.equal(body.signed.exists, false);
  assert.deepEqual(body.checks, []);
  await app.close();
});

test('invalid waiver requests produce a warning instead of a 500', async () => {
  const root = await fixture();
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await writeFile(join(runDir, 'waiver-requests.json'), '{');
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/waivers',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(body.requests, []);
  assert.ok(
    body.warnings.some((warning: string) =>
      warning.includes('waiver-requests.json'),
    ),
  );
  await app.close();
});

test('waiver view reports link support and approval status', async (t) => {
  const root = await fixture();
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  const stateDir = await mkdtemp(join(tmpdir(), 'atd-waiver-view-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const body = await waiverView(
    loadConfig({ token: TOKEN, stateDir }),
    runDir,
  );
  assert.equal(body.linkEnabled, false);
  assert.equal(body.approval['WVR-1'].status, 'none');
  assert.equal(body.approval['WVR-1'].requiredApprovers, 1);
  assert.equal(body.approval['WVR-2'].requiredApprovers, 2);
});

test('run status reports whether waiver files exist', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().has_waivers, true);
  await app.close();
});

test('signed waiver view uses approved_by from the signed artifact', async (t) => {
  const root = await fixture();
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await writeFile(
    join(runDir, 'artifacts', 'coverage-waiver.json'),
    JSON.stringify({
      artifact_type: 'coverage_waiver',
      created_at: '2026-12-06T10:00:00Z',
      waivers: [
        { waiver_id: 'WVR-1', approved_by: ['李四'] },
      ],
    }),
  );
  const stateDir = await mkdtemp(join(tmpdir(), 'atd-waiver-view-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const body = await waiverView(
    loadConfig({ token: TOKEN, stateDir }),
    runDir,
  );
  assert.deepEqual(body.requests[0].approved_by, ['李四']);
});
