import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { verifyLifecycle } from '../lifecycle.js';
import { expectedArtifactContentHash, computeContentHash } from '../lifecycle.js';
import { migrateRun } from '../migrate.js';
import { runCli, tempDir } from './helpers.js';

type Obj = Record<string, any>;

const HASH = 'sha256:' + '0'.repeat(64);

function artifact(artifactId: string, status = 'approved'): Obj {
  return {
    artifact_id: artifactId,
    artifact_type: 'conflict_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1@v1' }],
    created_by: 'legacy',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: HASH,
    status,
    quality_status: status !== 'draft' ? 'passed' : 'pending',
    lineage: [],
    supersedes: null,
    conflicts: [],
  };
}

function writeRun(runDir: string): void {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  mkdirSync(join(runDir, 'gates'));
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'R1',
      project_id: 'P1',
      task_id: 'R1',
      dag: 'first-design',
      artifacts: [],
      gates: {},
    }),
    'utf8',
  );
}

test('dry run reports without changing files', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  writeRun(runDir);
  const path = join(runDir, 'artifacts', 'legacy.json');
  writeFileSync(path, JSON.stringify(artifact('CF-IR-1')), 'utf8');
  const before = readFileSync(path, 'utf8');

  const report = migrateRun(runDir, false);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['applied'], false);
  const action = report['actions'][0];
  assert.equal(action['sealed'], true);
  assert.equal(action['ledger_added'], true);
  assert.equal(readFileSync(path, 'utf8'), before);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  assert.deepEqual(run['artifacts'], []);
});

test('apply seals and records legacy artifact', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  writeRun(runDir);
  const path = join(runDir, 'artifacts', 'legacy.json');
  writeFileSync(path, JSON.stringify(artifact('CF-IR-1')), 'utf8');

  const report = migrateRun(runDir, true);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['applied'], true);
  const migrated = JSON.parse(readFileSync(path, 'utf8'));
  assert.notEqual(migrated['content_hash'], HASH);
  assert.equal(migrated['status'], 'approved');
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  assert.equal(run['artifacts'][0]['artifact_id'], 'CF-IR-1');
  assert.equal(run['migrations'][0]['name'], 'lifecycle-hash-v1');
  assert.equal(verifyLifecycle(runDir)['status'], 'pass');
});

test('draft artifact is left unchanged', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  writeRun(runDir);
  const path = join(runDir, 'artifacts', 'draft.json');
  writeFileSync(path, JSON.stringify(artifact('CF-IR-2', 'draft')), 'utf8');
  const report = migrateRun(runDir, true);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['actions'][0]['sealed'], false);
  assert.equal(report['actions'][0]['ledger_added'], false);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(data['content_hash'], HASH);
});

test('tampered ledgered artifact is refused', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  writeRun(runDir);
  const path = join(runDir, 'artifacts', 'bad.json');
  writeFileSync(path, JSON.stringify(artifact('CF-IR-3')), 'utf8');
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  run['artifacts'] = [
    {
      artifact_id: 'CF-IR-3',
      path: 'artifacts/bad.json',
      content_hash: 'sha256:' + 'f'.repeat(64),
    },
  ];
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(run), 'utf8');

  const report = migrateRun(runDir, true);
  assert.equal(report['status'], 'fail');
  assert.ok(report['errors'].length > 0);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(data['content_hash'], HASH);
});

test('migrate skips ancillary reports from the shared lifecycle set', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  writeRun(runDir);
  const reports = {
    'code-validation-report.json': { status: 'pass', artifact_type: 'code_validation_report' },
    'preflight-report-ir.json': { status: 'pass', artifact_type: 'preflight_report_ir' },
  };
  for (const [name, payload] of Object.entries(reports)) {
    writeFileSync(
      join(runDir, 'artifacts', name),
      JSON.stringify({ ...payload, content_hash: HASH }),
      'utf8',
    );
  }

  const report = migrateRun(runDir, true);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.deepEqual(report['actions'], []);
  for (const name of Object.keys(reports)) {
    const data = JSON.parse(
      readFileSync(join(runDir, 'artifacts', name), 'utf8'),
    );
    assert.equal(data['content_hash'], HASH, `${name} must stay ancillary`);
  }
});

test('migrate re-seals automation artifacts with their owning hash recipe', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  writeRun(runDir);
  const manifest = {
    artifact_id: 'CM-IR-1',
    artifact_type: 'code_manifest',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [],
    created_by: 'legacy',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: HASH,
    status: 'approved',
    quality_status: 'passed',
    lineage: [],
    supersedes: null,
    code_root: 'workspace/code',
    artifacts: [],
  };
  const path = join(runDir, 'artifacts', 'code-manifest.json');
  writeFileSync(path, JSON.stringify(manifest), 'utf8');

  const report = migrateRun(runDir, true);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  const migrated = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(migrated['content_hash'], expectedArtifactContentHash(migrated));
  assert.notEqual(migrated['content_hash'], computeContentHash(migrated));
  assert.equal(verifyLifecycle(runDir)['status'], 'pass');
});

test('migrate CLI', async (t) => {
  const temp = await tempDir(t);
  const runDir = join(temp.path, 'run');
  writeRun(runDir);
  const path = join(runDir, 'artifacts', 'legacy.json');
  writeFileSync(path, JSON.stringify(artifact('CF-IR-4')), 'utf8');
  const result = await runCli(['migrate-run', '--run-dir', runDir, '--apply']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['applied'], true);
});
