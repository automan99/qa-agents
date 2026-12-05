import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { readJson, runCli, tempDir } from './helpers.js';

function writeRun(runDir: string): void {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  mkdirSync(join(runDir, 'gates'), { recursive: true });
  const run = {
    run_id: 'R1',
    project_id: 'P1',
    task_id: 'R1',
    dag: 'first-design',
    state: 'running',
    created_at: '2026-12-04T10:00:00Z',
    schema_version: '1.0',
    tool_contract_version: '1.0',
    inputs: [],
    phases: { A1: { status: 'passed' } },
    artifacts: [],
    gates: {},
  };
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(run), 'utf8');
}

test('plan command emits A2 as ready', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const result = await runCli(['plan', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stderr);
  const plan = (await readJson(join(runDir, 'plan.json'))) as Record<
    string,
    unknown
  >;
  assert.deepEqual(plan['ready'], ['A2']);
});

test('group modules command groups test points', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const points = {
    artifact_type: 'test_point_ir',
    test_points: [
      { id: 'TP-1', module: 'order' },
      { id: 'TP-2', module: 'payment' },
      { id: 'TP-3', module: 'order' },
    ],
  };
  writeFileSync(
    join(runDir, 'artifacts', 'test-point-ir.json'),
    JSON.stringify(points),
    'utf8',
  );
  const result = await runCli(['group-modules', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stderr);
  const groups = await readJson(join(runDir, 'artifacts', 'module-groups.json'));
  assert.deepEqual(groups, {
    order: ['TP-1', 'TP-3'],
    payment: ['TP-2'],
  });
});

test('validate skips ancillary json without artifact_type', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  writeFileSync(
    join(runDir, 'artifacts', 'assembly-narrative.json'),
    JSON.stringify({ pending_items: [] }),
    'utf8',
  );
  const result = await runCli(['validate', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes('已校验 0 个产物'));
});

test('validate rejects envelope-like json without artifact_type', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  writeFileSync(
    join(runDir, 'artifacts', 'bad.json'),
    JSON.stringify({ artifactType: 'test_case_ir' }),
    'utf8',
  );
  const result = await runCli(['validate', '--run-dir', runDir]);
  assert.notEqual(result.status, 0);
  assert.ok((result.stdout + result.stderr).includes('bad.json'));
});

function envelope(caseIds: string[]): Record<string, unknown> {
  return {
    artifact_id: 'TC-IR-MODULE',
    artifact_type: 'test_case_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1' }],
    created_by: 'test',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: 'sha256:' + 'e'.repeat(64),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    test_cases: caseIds.map((caseId) => ({
      case_id: caseId,
      title: 'case',
      module: 'order',
      priority: 'P1',
      test_type: 'functional',
      design_method: 'scenario',
      preconditions: ['p'],
      test_data: [{ x: 1 }],
      steps: ['s'],
      expected_results: ['ok'],
      requirement_ids: ['REQ-1'],
      test_point_ids: ['TP-1'],
      source_refs: [{ document: 'PRD-1' }],
      version: 1,
      change_status: 'NEW',
      status: 'draft',
    })),
  };
}

test('merge cases command merges module artifacts', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const casesDir = join(runDir, 'artifacts', 'cases');
  mkdirSync(casesDir);
  writeFileSync(
    join(casesDir, 'order.json'),
    JSON.stringify(envelope(['TC-1', 'TC-2'])),
    'utf8',
  );
  writeFileSync(
    join(casesDir, 'payment.json'),
    JSON.stringify(envelope(['TC-3'])),
    'utf8',
  );
  const result = await runCli(['merge-cases', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stderr);
  const merged = (await readJson(
    join(runDir, 'artifacts', 'test-case-ir.json'),
  )) as Record<string, any>;
  assert.equal((merged['test_cases'] as unknown[]).length, 3);
  assert.equal(merged['artifact_type'], 'test_case_ir');
});

test('merge cases rejects invalid module artifact', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const casesDir = join(runDir, 'artifacts', 'cases');
  mkdirSync(casesDir);
  writeFileSync(
    join(casesDir, 'bad.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      test_cases: [{ case_id: 'TC-1' }],
    }),
    'utf8',
  );
  const result = await runCli(['merge-cases', '--run-dir', runDir]);
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('bad.json'));
});
