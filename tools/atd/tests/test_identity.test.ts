import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { runCli, tempDir } from './helpers.js';

function writeWaiverFixture(root: string): {
  runDir: string;
  input: string;
} {
  const runDir = join(root, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1' }),
    'utf8',
  );
  writeFileSync(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      obligations: [
        {
          obligation_id: 'OBL-1',
          risk_level: 'HIGH',
          status: 'pending',
        },
      ],
      summary: {},
    }),
    'utf8',
  );
  const now = Date.now();
  const input = join(root, 'request.json');
  writeFileSync(
    input,
    JSON.stringify({
      waiver_id: 'WVR-1',
      obligation_id: 'OBL-1',
      risk_level: 'HIGH',
      reason_code: 'other',
      rationale: 'x',
      residual_risk: 'x',
      residual_risk_owner: 'owner',
      compensating_verification: [
        {
          type: 'manual_verification',
          description: 'x',
          schedule: 'later',
        },
      ],
      remediation_plan: {
        description: 'x',
        target_date: '2027-01-01',
      },
      approved_by: ['qa'],
      approved_at: new Date(now).toISOString(),
      expires_at: new Date(now + 10 * 86_400_000).toISOString(),
    }),
    'utf8',
  );
  return { runDir, input };
}

test('approve-waiver records the --operator in the audit event', async (t) => {
  const temp = await tempDir(t);
  const { runDir, input } = writeWaiverFixture(temp.path);
  const result = await runCli(
    [
      'approve-waiver',
      '--run-dir',
      runDir,
      '--input',
      input,
      '--operator',
      'tp:123',
      '--json',
    ],
    { env: { ATD_LEDGER_KEY: 'operator-key' } },
  );
  assert.equal(result.status, 0, result.stderr);
  const events = readFileSync(join(runDir, 'logs', 'audit.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const approved = events.find((event) => event.event === 'waiver_approved');
  assert.ok(approved);
  assert.equal(approved.operator, 'tp:123');
});

test('submit-review records --by as submitted_by', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'R1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      phases: {},
      gates: { G4: 'pass' },
      hitl: { cases: true },
    }),
    'utf8',
  );
  writeFileSync(
    join(runDir, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      schema_version: '2.0',
      test_cases: [{ case_id: 'TC-001', title: 'A' }],
    }),
    'utf8',
  );
  const opened = await runCli([
    'open-review',
    '--run-dir',
    runDir,
    '--stage',
    'cases',
    '--json',
  ]);
  assert.equal(opened.status, 0, opened.stderr);
  const id = JSON.parse(opened.stdout).review.review_id as string;
  const marked = await runCli([
    'mark-review-item',
    '--run-dir',
    runDir,
    '--id',
    id,
    '--item',
    'TC-001',
    '--note',
    'x',
    '--json',
  ]);
  assert.equal(marked.status, 0, marked.stderr);
  const submitted = await runCli([
    'submit-review',
    '--run-dir',
    runDir,
    '--id',
    id,
    '--by',
    'tp:456',
    '--json',
  ]);
  assert.equal(submitted.status, 0, submitted.stderr);
  const record = JSON.parse(
    readFileSync(join(runDir, 'reviews', `${id}.json`), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(record.submitted_by, 'tp:456');
});
