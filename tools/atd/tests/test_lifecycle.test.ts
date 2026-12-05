import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  computeContentHash,
  sealArtifact,
  transitionArtifact,
  transitionArtifactInRun,
  verifyContentHash,
  verifyLifecycle,
} from '../lifecycle.js';
import { runCli, tempDir } from './helpers.js';

const HASH = 'sha256:' + '0'.repeat(64);

type Dict = Record<string, unknown>;

function envelope(artifactId = 'CF-IR-1'): Dict {
  return {
    artifact_id: artifactId,
    artifact_type: 'conflict_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1@v1' }],
    created_by: 'test',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: HASH,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    conflicts: [],
  };
}

function writeRun(runDir: string, dag = 'first-design'): void {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  mkdirSync(join(runDir, 'gates'));
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'R1',
      project_id: 'P1',
      task_id: 'R1',
      dag,
      artifacts: [],
      gates: {},
    }),
    'utf8',
  );
}

async function importOptional(specifier: string): Promise<Record<string, any>> {
  return (await import(specifier)) as Record<string, any>;
}

test('valid transition chain', () => {
  let artifact = envelope();
  artifact = transitionArtifact(artifact, 'validating');
  assert.equal(artifact['status'], 'validating');
  assert.notEqual(artifact['content_hash'], HASH);
  artifact = transitionArtifact(artifact, 'review_pending');
  artifact = transitionArtifact(artifact, 'approved', 'passed');
  artifact = transitionArtifact(artifact, 'published');
  assert.equal(artifact['status'], 'published');
});

test('illegal transition is rejected', () => {
  assert.throws(() => transitionArtifact(envelope(), 'approved'));
});

test('sealing detects payload tampering', () => {
  const artifact = transitionArtifact(envelope(), 'validating');
  assert.deepEqual(verifyContentHash(artifact), []);
  (artifact['conflicts'] as unknown[]).push({ id: 'CF-1' });
  assert.ok(verifyContentHash(artifact).length > 0);
});

test('approval requires passing quality', () => {
  let artifact = transitionArtifact(envelope(), 'validating');
  artifact = transitionArtifact(artifact, 'review_pending');
  assert.throws(() => transitionArtifact(artifact, 'approved'));
  const approved = transitionArtifact(artifact, 'approved', 'passed');
  assert.equal(approved['quality_status'], 'passed');
});

test('published artifact is immutable', () => {
  let artifact = transitionArtifact(envelope(), 'validating');
  artifact = transitionArtifact(artifact, 'review_pending');
  artifact = transitionArtifact(artifact, 'approved', 'passed');
  artifact = transitionArtifact(artifact, 'published');
  assert.throws(() => transitionArtifact(artifact, 'review_pending'));
});

test('tool built artifacts are sealed', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'prd.md');
  writeFileSync(path, '# Order\nminimum 200', 'utf8');
  const { buildDocumentIr } = await importOptional('../documents.js');
  const ir = buildDocumentIr(path, 'PRD-1', 'v1') as Dict;
  assert.deepEqual(verifyContentHash(ir), []);
  assert.equal(ir['content_hash'], computeContentHash(ir));
});

/* ------------------------- 运行目录内的生命周期 ------------------------- */

function writeGate(runDir: string, gate: string, status = 'pass'): void {
  writeFileSync(join(runDir, 'gates', `${gate}.json`), JSON.stringify({ status }), 'utf8');
}

function writeReviewReport(
  runDir: string,
  options: {
    verdict?: string;
    kind?: string;
    name?: string;
    targetArtifacts?: string[] | null;
  } = {},
): void {
  const verdict = options.verdict ?? 'pass';
  const kind = options.kind ?? 'review';
  let name = options.name ?? 'review-report.json';
  let data: Dict;
  if (kind === 'regression') {
    data = {
      artifact_id: 'RR-1',
      artifact_type: 'regression_report',
      status: 'draft',
      quality_status: 'pending',
      report_id: 'RR-1',
      verdict,
      review_status: 'COMPLETE',
      unaffected_assets_verified: true,
      regressions: [],
    };
    name = 'regression-report.json';
  } else {
    data = {
      artifact_id: 'REV-1',
      artifact_type: 'review_report',
      status: 'draft',
      quality_status: 'pending',
      review_id: 'REV-1',
      target_artifacts: options.targetArtifacts ?? [],
      verdict,
      review_status: 'complete',
      blockers: [],
    };
  }
  writeFileSync(join(runDir, 'artifacts', name), JSON.stringify(data), 'utf8');
}

function prepareRun(runDir: string): string {
  writeRun(runDir);
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');
  transitionArtifactInRun(runDir, artifactPath, 'validating');
  transitionArtifactInRun(runDir, artifactPath, 'review_pending');
  return artifactPath;
}

test('approval uses review report targeting the artifact', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactPath = prepareRun(runDir);
  writeGate(runDir, 'G4');
  writeReviewReport(runDir, {
    verdict: 'pass',
    name: 'targeted-pass.json',
    targetArtifacts: ['CF-IR-1'],
  });
  writeReviewReport(runDir, {
    verdict: 'fail',
    name: 'unrelated-fail.json',
    targetArtifacts: ['OTHER-IR'],
  });
  const approved = transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed');
  assert.equal(approved['status'], 'approved');
});

test('approval fails when targeted review report fails', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactPath = prepareRun(runDir);
  writeGate(runDir, 'G4');
  writeReviewReport(runDir, {
    verdict: 'fail',
    name: 'targeted-fail.json',
    targetArtifacts: ['CF-IR-1'],
  });
  writeReviewReport(runDir, {
    verdict: 'pass',
    name: 'unrelated-pass.json',
    targetArtifacts: ['OTHER-IR'],
  });
  assert.throws(() =>
    transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed'),
  );
});

test('approval requires passing review report', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactPath = prepareRun(runDir);
  writeGate(runDir, 'G4');
  assert.throws(
    () => transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed'),
    /评审报告/,
  );

  writeReviewReport(runDir, { verdict: 'fail' });
  assert.throws(() =>
    transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed'),
  );

  writeReviewReport(runDir, { verdict: 'pass' });
  const approved = transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed');
  assert.equal(approved['status'], 'approved');
});

test('approval requires review gate', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactPath = prepareRun(runDir);
  assert.throws(
    () => transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed'),
    /G4/,
  );

  writeGate(runDir, 'G4');
  writeReviewReport(runDir);
  const approved = transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed');
  assert.equal(approved['status'], 'approved');
});

test('change approval requires c-g4 and regression report', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir, 'change');
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');
  transitionArtifactInRun(runDir, artifactPath, 'validating');
  transitionArtifactInRun(runDir, artifactPath, 'review_pending');
  assert.throws(
    () => transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed'),
    /C-G4/,
  );

  writeGate(runDir, 'C-G4');
  assert.throws(
    () => transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed'),
    /回归报告/,
  );

  writeReviewReport(runDir, { kind: 'regression' });
  const approved = transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed');
  assert.equal(approved['status'], 'approved');
});

test('run transition requires gate before publish', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactPath = prepareRun(runDir);
  writeGate(runDir, 'G4');
  writeReviewReport(runDir);
  transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed');
  assert.throws(() => transitionArtifactInRun(runDir, artifactPath, 'published'));

  writeGate(runDir, 'G5');
  const published = transitionArtifactInRun(runDir, artifactPath, 'published');
  assert.equal(published['status'], 'published');
  assert.equal(verifyLifecycle(runDir)['status'], 'pass');
});

test('verify lifecycle detects tampering after publish', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifactPath = prepareRun(runDir);
  writeGate(runDir, 'G4');
  writeReviewReport(runDir);
  transitionArtifactInRun(runDir, artifactPath, 'approved', 'passed');
  writeGate(runDir, 'G5');
  transitionArtifactInRun(runDir, artifactPath, 'published');

  const tampered = JSON.parse(readFileSync(artifactPath, 'utf8')) as Dict;
  (tampered['conflicts'] as unknown[]).push({ id: 'CF-1' });
  sealArtifact(tampered);
  writeFileSync(artifactPath, JSON.stringify(tampered), 'utf8');

  const result = verifyLifecycle(runDir);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) => error.includes('content_hash')),
  );
});

test('verify lifecycle detects baseline manifest tampering', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');
  writeGate(runDir, 'G5');
  const { publishBaseline } = await importOptional('../baseline.js');
  const baseline = publishBaseline(
    runDir,
    join(dir.path, 'baseline'),
    'G5',
  ) as string;

  const target = join(baseline, 'artifacts', 'conflict-ir.json');
  writeFileSync(target, readFileSync(target, 'utf8') + ' ', 'utf8');
  const result = verifyLifecycle(runDir, { baselineDir: baseline });
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) => error.includes('manifest')),
  );
});

test('verify lifecycle rejects unlisted baseline file', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');
  writeGate(runDir, 'G5');
  const { publishBaseline } = await importOptional('../baseline.js');
  const baseline = publishBaseline(
    runDir,
    join(dir.path, 'baseline'),
    'G5',
  ) as string;
  writeFileSync(join(baseline, 'artifacts', 'extra.json'), '{}', 'utf8');
  const result = verifyLifecycle(runDir, { baselineDir: baseline });
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) => error.includes('未列出')),
  );
});

test('verify lifecycle accepts sealed baseline', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');
  writeGate(runDir, 'G5');
  const { publishBaseline } = await importOptional('../baseline.js');
  const baseline = publishBaseline(
    runDir,
    join(dir.path, 'baseline'),
    'G5',
  ) as string;
  const published = JSON.parse(
    readFileSync(join(baseline, 'artifacts', 'conflict-ir.json'), 'utf8'),
  ) as Dict;
  assert.deepEqual(verifyContentHash(published), []);
  assert.equal(
    verifyLifecycle(runDir, { baselineDir: baseline })['status'],
    'pass',
  );
});

test('transition cli and verify cli', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');

  for (const target of ['validating', 'review_pending']) {
    const result = await runCli([
      'transition-artifact',
      '--run-dir',
      runDir,
      '--artifact',
      artifactPath,
      '--to',
      target,
    ]);
    assert.equal(result.status, 0, result.stderr);
  }
  writeGate(runDir, 'G4');
  writeReviewReport(runDir);
  let result = await runCli([
    'transition-artifact',
    '--run-dir',
    runDir,
    '--artifact',
    artifactPath,
    '--to',
    'approved',
    '--quality-status',
    'passed',
  ]);
  assert.equal(result.status, 0, result.stderr);
  writeGate(runDir, 'G5');
  result = await runCli([
    'transition-artifact',
    '--run-dir',
    runDir,
    '--artifact',
    artifactPath,
    '--to',
    'published',
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = await runCli(['verify-lifecycle', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal((JSON.parse(result.stdout) as Dict)['status'], 'pass');
});

/* ------------------------------ 台账签名 ------------------------------ */

function withLedgerKey(t: { after: (fn: () => void) => void }, key: string): void {
  const previous = process.env.ATD_LEDGER_KEY;
  process.env.ATD_LEDGER_KEY = key;
  t.after(() => {
    if (previous === undefined) delete process.env.ATD_LEDGER_KEY;
    else process.env.ATD_LEDGER_KEY = previous;
  });
}

test('signature detects ledger tampering', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');
  withLedgerKey(t, 'test-key');

  transitionArtifactInRun(runDir, artifactPath, 'validating');
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Dict;
  const signature = run['artifacts_signature'] as Dict;
  assert.equal(signature['algorithm'], 'hmac-sha256');
  assert.equal(verifyLifecycle(runDir)['status'], 'pass');

  (run['artifacts'] as Dict[])[0]['content_hash'] = 'sha256:' + 'f'.repeat(64);
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(run), 'utf8');
  const result = verifyLifecycle(runDir);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) => error.includes('签名')),
  );
});

test('signed ledger requires key to verify', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const artifactPath = join(runDir, 'artifacts', 'conflict-ir.json');
  writeFileSync(artifactPath, JSON.stringify(envelope()), 'utf8');
  withLedgerKey(t, 'test-key');
  transitionArtifactInRun(runDir, artifactPath, 'validating');

  delete process.env.ATD_LEDGER_KEY;
  const result = verifyLifecycle(runDir);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) => error.includes('ATD_LEDGER_KEY')),
  );
});
