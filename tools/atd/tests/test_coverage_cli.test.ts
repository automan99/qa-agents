import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse as parseYaml } from 'yaml';

import { _artifacts_with_run_metadata } from '../cli.js';
import { compute_obligation_id, typed_target_key } from '../coverage.js';
import { sealArtifact, verifyContentHash } from '../lifecycle.js';
import { render_document } from '../render.js';
import { create_waiver } from '../waiver.js';
import { readJson, repoPath, runCli, tempDir } from './helpers.js';

const RULES = repoPath('rules');
const GOLDEN_V2 = repoPath(
  'evaluation',
  'golden-dataset',
  'reference',
  'ORD-001-V2',
);

function envelope(
  artifactId: string,
  artifactType: string,
  contentHash: string,
): Record<string, any> {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P3',
    task_id: 'R3',
    source_refs: [{ document: 'PRD-1' }],
    created_by: 'test',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
  };
}

function makeRunDir(tmp: string, runData: Record<string, any>): string {
  const run = join(tmp, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  mkdirSync(join(run, 'gates'));
  writeFileSync(join(run, 'run.json'), JSON.stringify(runData), 'utf8');
  return run;
}

test('dag has coverage nodes', () => {
  const dag = parseYaml(
    readFileSync(
      repoPath('orchestration', 'dag', 'first-design.yaml'),
      'utf8',
    ),
  ) as Record<string, any>;
  const ids = new Set(
    (dag['nodes'] as Array<Record<string, any>>).map((node) => node['id']),
  );
  assert.ok(ids.has('A4.5'));
  assert.ok(ids.has('A5.5'));
});

test('render contains coverage report', () => {
  const document = render_document({
    coverage_obligation_ir: {
      obligations: [],
      summary: {
        total: 1,
        covered: 1,
        pending: 0,
        not_applicable: 0,
        waived: 0,
        uncovered: 0,
        by_family: { requirement: { total: 1, covered: 1 } },
        by_risk_tier: { MEDIUM: { total: 1, covered: 1 } },
      },
      gaps: [],
    },
  });
  assert.ok(document.includes('覆盖义务'));
  assert.ok(document.includes('L1 需求覆盖'));
  assert.ok(document.includes('L2 覆盖项（点级）'));
  assert.ok(document.includes('L2 覆盖项（用例证据）'));
  assert.ok(document.includes('L3 风险加权覆盖'));
  assert.ok(document.includes('L4 参数组合覆盖'));
  assert.ok(document.includes('### 按 family 统计'));
  assert.ok(document.includes('| requirement | 1 | 1 |'));
  assert.ok(document.includes('### 按风险等级统计'));
  assert.ok(document.includes('| MEDIUM | 1 | 1 |'));
});

test('derive obligations cli writes ledger', async (t) => {
  const dir = await tempDir(t);
  const run = makeRunDir(dir.path, {
    run_id: 'R1',
    project_id: 'P1',
    phases: {},
    artifacts: [],
    gates: {},
  });
  const result = await runCli(['derive-obligations', '--run-dir', run]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(run, 'artifacts', 'coverage-obligation-ir.json')));
});

test('check coverage flags stale after source change', async (t) => {
  const dir = await tempDir(t);
  const run = makeRunDir(dir.path, {
    run_id: 'R3',
    project_id: 'P3',
    created_at: '2026-12-04T10:00:00Z',
    phases: {},
    artifacts: [],
    gates: {},
  });
  const obligationId = compute_obligation_id(
    'requirement',
    typed_target_key({ type: 'requirement', id: 'REQ-1' }),
    'REQ',
    'requirement',
  );
  const requirementHash = 'sha256:' + '1'.repeat(64);
  const requirement = envelope(
    'REQ-IR-1',
    'requirement_ir',
    requirementHash,
  );
  requirement['requirements'] = [
    {
      id: 'REQ-1',
      title: 'amount',
      description: 'd',
      type: 'functional',
      priority: 'P2',
      acceptance_criteria: ['ok'],
      source_refs: [{ document: 'PRD-1' }],
      trust_level: 'explicit_requirement',
      confidence: 1.0,
      status: 'active',
    },
  ];
  const point = envelope('TP-IR-1', 'test_point_ir', 'sha256:' + '2'.repeat(64));
  point['test_points'] = [
    {
      id: 'TP-1',
      coverage_obligation_ids: [obligationId],
      coverage_evidence: [
        {
          obligation_id: obligationId,
          requirement_id: 'REQ-1',
          test_point_id: 'TP-1',
        },
      ],
    },
  ];
  const requirementPath = join(run, 'artifacts', 'requirement-ir.json');
  writeFileSync(requirementPath, JSON.stringify(requirement), 'utf8');
  writeFileSync(
    join(run, 'artifacts', 'test-point-ir.json'),
    JSON.stringify(point),
    'utf8',
  );

  let result = await runCli(['derive-obligations', '--run-dir', run]);
  assert.equal(result.status, 0, result.stderr);
  result = await runCli(['check-coverage', '--run-dir', run, '--json']);
  assert.equal(result.status, 1);
  const before = JSON.parse(result.stdout);
  assert.equal(before['summary']['point_covered'], 1);
  assert.equal(before['summary']['stale'], 0);

  // 来源产物变化，但旧证据仍在：旧证据必须失效。
  requirement['content_hash'] = 'sha256:' + '3'.repeat(64);
  writeFileSync(requirementPath, JSON.stringify(requirement), 'utf8');
  result = await runCli(['check-coverage', '--run-dir', run, '--json']);
  assert.equal(result.status, 1);
  const after = JSON.parse(result.stdout);
  assert.ok(after['summary']['stale'] > 0);

  // 第二次运行：台账已重定基，但 stale 必须粘滞，不能靠旧证据恢复。
  result = await runCli(['check-coverage', '--run-dir', run, '--json']);
  assert.equal(result.status, 1);
  const again = JSON.parse(result.stdout);
  assert.ok(again['summary']['stale'] > 0);
  assert.equal(again['summary']['point_covered'], 0);
  const ledger = (await readJson(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
  )) as Record<string, any>;
  assert.equal(
    ledger['source_artifact_hashes']['requirement_ir'],
    requirement['content_hash'],
  );
});

/** 写入一份 requirement + test point 来源，使 L1 需求覆盖为 1/1。 */
function writeMetricsSources(run: string): void {
  const obligationId = compute_obligation_id(
    'requirement',
    typed_target_key({ type: 'requirement', id: 'REQ-1' }),
    'REQ',
    'requirement',
  );
  const requirement = envelope(
    'REQ-IR-1',
    'requirement_ir',
    'sha256:' + '1'.repeat(64),
  );
  requirement['requirements'] = [
    {
      id: 'REQ-1',
      title: 'amount',
      description: 'd',
      type: 'functional',
      priority: 'P2',
      acceptance_criteria: ['ok'],
      source_refs: [{ document: 'PRD-1' }],
      trust_level: 'explicit_requirement',
      confidence: 1.0,
      status: 'active',
    },
  ];
  const point = envelope('TP-IR-1', 'test_point_ir', 'sha256:' + '2'.repeat(64));
  point['test_points'] = [
    {
      id: 'TP-1',
      requirement_ids: ['REQ-1'],
      coverage_obligation_ids: [obligationId],
      coverage_evidence: [
        {
          obligation_id: obligationId,
          requirement_id: 'REQ-1',
          test_point_id: 'TP-1',
        },
      ],
    },
  ];
  writeFileSync(
    join(run, 'artifacts', 'requirement-ir.json'),
    JSON.stringify(requirement),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'test-point-ir.json'),
    JSON.stringify(point),
    'utf8',
  );
}

async function metricsRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<{ dir: Awaited<ReturnType<typeof tempDir>>; run: string }> {
  const dir = await tempDir(t);
  const run = makeRunDir(dir.path, {
    run_id: 'R-MET',
    project_id: 'P1',
    created_at: '2026-12-04T10:00:00Z',
    phases: {},
    artifacts: [],
    gates: {},
  });
  writeMetricsSources(run);
  const derived = await runCli(['derive-obligations', '--run-dir', run]);
  assert.equal(derived.status, 0, derived.stderr);
  return { dir, run };
}

test('check coverage writes metrics artifact by default', async (t) => {
  const { run } = await metricsRun(t);
  const result = await runCli(['check-coverage', '--run-dir', run, '--json']);
  const stdout = JSON.parse(result.stdout);
  const metricsPath = join(run, 'artifacts', 'coverage-metrics.json');
  assert.ok(existsSync(metricsPath));

  const artifact = (await readJson(metricsPath)) as Record<string, any>;
  assert.equal(artifact['artifact_type'], 'coverage_metrics');
  assert.match(artifact['content_hash'], /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(verifyContentHash(artifact), []);
  assert.equal(artifact['summary']['total'], stdout['summary']['total']);
  assert.equal(artifact['metrics']['requirement_coverage'], 1);
  assert.equal(artifact['metrics']['covered_requirements'], 1);
  assert.equal(artifact['metrics']['total_requirements'], 1);
  assert.equal(artifact['metrics']['acceptance_criteria_coverage'], 1);
  assert.ok(Array.isArray(artifact['gaps']));

  const ledger = (await readJson(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
  )) as Record<string, any>;
  assert.equal(artifact['ledger_artifact_id'], ledger['artifact_id']);
  assert.equal(artifact['ledger_content_hash'], ledger['content_hash']);
});

test('check coverage --out writes metrics to the given path', async (t) => {
  const { dir, run } = await metricsRun(t);
  const out = join(dir.path, 'custom-coverage-metrics.json');
  const result = await runCli([
    'check-coverage',
    '--run-dir',
    run,
    '--json',
    '--out',
    out,
  ]);
  assert.ok(existsSync(out), result.stderr);
  assert.ok(!existsSync(join(run, 'artifacts', 'coverage-metrics.json')));
  const artifact = (await readJson(out)) as Record<string, any>;
  assert.equal(artifact['artifact_type'], 'coverage_metrics');
  assert.deepEqual(verifyContentHash(artifact), []);
});

test('validate accepts coverage metrics artifact', async (t) => {
  const { run } = await metricsRun(t);
  const check = await runCli(['check-coverage', '--run-dir', run, '--json']);
  assert.ok(check.status === 0 || check.status === 1);
  const metricsPath = join(run, 'artifacts', 'coverage-metrics.json');
  const result = await runCli(['validate', '--artifact', metricsPath]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('review obligations cli merges and audits', async (t) => {
  const dir = await tempDir(t);
  const run = makeRunDir(dir.path, {
    run_id: 'R-REV',
    project_id: 'P1',
    phases: {},
    artifacts: [],
    gates: {},
  });
  writeFileSync(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      obligations: [],
      summary: {},
      gaps: [],
    }),
    'utf8',
  );
  const review = join(dir.path, 'review-obligations.json');
  writeFileSync(
    review,
    JSON.stringify({
      artifact_type: 'review_obligations',
      obligations: [
        {
          obligation_id: 'COB-REV-1',
          family: 'boundary',
          coverage_item: 'max',
          target: { type: 'requirement', id: 'REQ-1' },
          risk_level: 'HIGH',
          required_evidence: [{ field: 'boundary_value', match: 'present' }],
          source_refs: [{ document: 'review' }],
          rationale: 'missed boundary',
        },
      ],
    }),
    'utf8',
  );

  const result = await runCli([
    'review-obligations',
    '--run-dir',
    run,
    '--input',
    review,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const merged = (await readJson(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
  )) as Record<string, any>;
  const row = merged['obligations'][0] as Record<string, any>;
  assert.match(row['obligation_id'], /^COB-BOUNDARY-[0-9a-f]{12}$/);
  assert.equal(row['reviewer_obligation_id'], 'COB-REV-1');
  assert.equal(row['origin'], 'reviewer');
  assert.equal(row['status'], 'uncovered');
  const reviewArtifact = (await readJson(
    join(run, 'artifacts', 'review-obligations.json'),
  )) as Record<string, any>;
  assert.equal(reviewArtifact['obligations'][0]['obligation_id'], row['obligation_id']);
  assert.equal(reviewArtifact['obligations'][0]['reviewer_obligation_id'], 'COB-REV-1');
  assert.equal(reviewArtifact['merge_stats']['added'], 1);
  const audit = readFileSync(join(run, 'logs', 'audit.jsonl'), 'utf8');
  assert.ok(audit.includes('review_obligations_merged'));
});

test('sanitize review input cli writes manifest artifact', async (t) => {
  const dir = await tempDir(t);
  const run = makeRunDir(dir.path, {
    run_id: 'R-SAN',
    project_id: 'P1',
    created_at: '2026-12-04T10:00:00Z',
  });
  writeFileSync(
    join(run, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({ artifact_type: 'requirement_ir' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({ artifact_type: 'test_case_ir' }),
    'utf8',
  );
  const out = join(dir.path, 'review-input');
  const result = await runCli([
    'sanitize-review-input',
    '--run-dir',
    run,
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(out, 'manifest.json')));
  assert.ok(!existsSync(join(run, 'review-input', 'manifest.json')));
  const artifact = (await readJson(
    join(run, 'artifacts', 'review-input-manifest.json'),
  )) as Record<string, any>;
  assert.equal(artifact['artifact_type'], 'review_input_manifest');
  const types = new Set(
    (artifact['files'] as Array<Record<string, any>>).map(
      (entry) => entry['artifact_type'],
    ),
  );
  assert.ok(types.has('requirement_ir'));
  assert.ok(!types.has('test_case_ir'));
});

test('validate accepts review input manifest', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  let result = await runCli(['sanitize-review-input', '--run-dir', run]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(run, 'artifacts', 'review-input-manifest.json')));
  result = await runCli(['validate', '--run-dir', run]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('validate rejects invalid review input manifest', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  const result = await runCli(['sanitize-review-input', '--run-dir', run]);
  assert.equal(result.status, 0, result.stderr);
  const manifestPath = join(run, 'artifacts', 'review-input-manifest.json');
  const manifest = (await readJson(manifestPath)) as Record<string, any>;
  delete manifest['excluded_files'];
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  const invalid = await runCli(['validate', '--run-dir', run]);
  assert.notEqual(invalid.status, 0);
  assert.ok((invalid.stdout + invalid.stderr).includes('excluded_files'));
});

/* RunProfileCliTest */
function runDirWithProfile(tmp: string, profile: string | null): string {
  const run = join(tmp, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  mkdirSync(join(run, 'gates'));
  const runData: Record<string, any> = {
    run_id: 'R1',
    project_id: 'P1',
    phases: {},
    artifacts: [],
    gates: {},
  };
  if (profile !== null) runData['coverage_profile'] = profile;
  writeFileSync(join(run, 'run.json'), JSON.stringify(runData), 'utf8');
  return run;
}

function writeG3Artifacts(run: string): void {
  const requirement = {
    artifact_type: 'requirement_ir',
    schema_version: '1.0',
    requirements: [{ id: 'REQ-1', priority: 'P2' }],
  };
  const point = {
    artifact_type: 'test_point_ir',
    schema_version: '1.0',
    test_points: [{ id: 'TP-1', requirement_ids: ['REQ-1'] }],
  };
  const ledger: Record<string, any> = {
    artifact_type: 'coverage_obligation_ir',
    obligations: [
      {
        obligation_id: 'COB-H1',
        origin: 'catalog',
        family: 'boundary',
        dimension_id: 'bva',
        coverage_item: 'min',
        technique: 'bva',
        target: { type: 'requirement', id: 'REQ-1' },
        risk_level: 'HIGH',
        required_evidence: [],
        source_refs: [],
        status: 'uncovered',
        covered_by: { test_point_ids: [], test_case_ids: [] },
        disposition: null,
      },
    ],
    summary: {},
    gaps: [],
  };
  sealArtifact(ledger);
  const entries: Array<[string, Record<string, any>]> = [
    ['requirement-ir.json', requirement],
    ['test-point-ir.json', point],
    ['coverage-obligation-ir.json', ledger],
  ];
  for (const [name, data] of entries) {
    writeFileSync(join(run, 'artifacts', name), JSON.stringify(data), 'utf8');
  }
}

test('check gate activates v2 for migrated profile', async (t) => {
  const dir = await tempDir(t);
  const run = runDirWithProfile(dir.path, 'obligation-v1');
  writeG3Artifacts(run);
  const result = await runCli(['check-gate', '--gate', 'G3', '--run-dir', run]);
  assert.equal(result.status, 1, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.ok(
    (report['blockers'] as string[]).some((blocker) =>
      blocker.includes('仍未覆盖'),
    ),
    report['blockers'],
  );
});

test('check gate skips v2 for explicit legacy', async (t) => {
  const dir = await tempDir(t);
  const run = runDirWithProfile(dir.path, 'legacy');
  writeG3Artifacts(run);
  const result = await runCli(['check-gate', '--gate', 'G3', '--run-dir', run]);
  assert.equal(result.status, 0, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.ok(
    !(report['blockers'] as string[]).some((blocker) =>
      blocker.includes('仍未覆盖'),
    ),
    report['blockers'],
  );
});

test('check gate reports malformed run json', async (t) => {
  const dir = await tempDir(t);
  const run = runDirWithProfile(dir.path, null);
  writeFileSync(join(run, 'run.json'), '{not-json', 'utf8');
  const result = await runCli(['check-gate', '--gate', 'G3', '--run-dir', run]);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('run.json'));
  assert.equal(result.stdout, '');
});

test('empty run json is still injected', async (t) => {
  const dir = await tempDir(t);
  const run = runDirWithProfile(dir.path, null);
  writeFileSync(join(run, 'run.json'), '{}', 'utf8');
  const [artifacts, error] = _artifacts_with_run_metadata(run);
  assert.equal(error, null);
  assert.ok(artifacts !== null && 'run' in artifacts);
  assert.deepEqual(artifacts!['run'], {});
});

function writeRulesArtifacts(run: string, withLedger: boolean): void {
  const testCaseIr = {
    artifact_type: 'test_case_ir',
    schema_version: '1.0',
    test_cases: [],
  };
  writeFileSync(
    join(run, 'artifacts', 'test-case-ir.json'),
    JSON.stringify(testCaseIr),
    'utf8',
  );
  if (withLedger) {
    writeFileSync(
      join(run, 'artifacts', 'coverage-obligation-ir.json'),
      JSON.stringify({
        artifact_type: 'coverage_obligation_ir',
        obligations: [],
        summary: {},
        gaps: [],
      }),
      'utf8',
    );
  }
}

function runRules(run: string) {
  return runCli(['check-rules', '--run-dir', run, '--rules-root', RULES]);
}

test('check rules allows migration pending with ledger', async (t) => {
  const dir = await tempDir(t);
  const run = runDirWithProfile(dir.path, 'obligation-v1');
  writeRulesArtifacts(run, true);
  const result = await runRules(run);
  const report = JSON.parse(result.stdout);
  assert.ok(
    !(report['errors'] as string[]).some((error) => error.includes('QA-GOV-003')),
    report['errors'],
  );
});

test('check rules blocks migrated profile without ledger', async (t) => {
  const dir = await tempDir(t);
  const run = runDirWithProfile(dir.path, 'obligation-v1');
  writeRulesArtifacts(run, false);
  const result = await runRules(run);
  const report = JSON.parse(result.stdout);
  assert.ok(
    (report['errors'] as string[]).some((error) => error.includes('QA-GOV-003')),
    report['errors'],
  );
});

test('check rules reports malformed run json', async (t) => {
  const dir = await tempDir(t);
  const run = runDirWithProfile(dir.path, null);
  writeFileSync(join(run, 'run.json'), '{not-json', 'utf8');
  const result = await runRules(run);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('run.json'));
});

/* RevalidatePreDesignTest */
test('fresh change run allows uncovered in pre design', async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-CHANGE',
      project_id: 'P1',
      coverage_profile: 'obligation-v1',
      phases: {},
      artifacts: [],
      gates: {},
    }),
    'utf8',
  );
  const baseline = join(dir.path, 'baseline');
  mkdirSync(join(baseline, 'artifacts'), { recursive: true });
  copyFileSync(
    join(GOLDEN_V2, 'artifacts', 'coverage-obligation-ir.json'),
    join(baseline, 'artifacts', 'coverage-obligation-ir.json'),
  );

  const strict = await runCli([
    'revalidate-coverage',
    '--run-dir',
    run,
    '--baseline-dir',
    baseline,
  ]);
  assert.equal(strict.status, 1, strict.stdout);

  const relaxed = await runCli([
    'revalidate-coverage',
    '--run-dir',
    run,
    '--baseline-dir',
    baseline,
    '--allow-uncovered',
  ]);
  assert.equal(relaxed.status, 0, relaxed.stdout);
});

/* ObligationPipelineE2ETest */
async function initRunViaCli(tmp: string): Promise<string> {
  const doc = repoPath(
    'evaluation',
    'golden-dataset',
    'requirements',
    'ORD-001.md',
  );
  const result = await runCli([
    'init-run',
    '--root',
    join(tmp, '.atd'),
    '--project',
    'E2E',
    '--run-id',
    'RUN-E2E',
    '--doc',
    doc,
  ]);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('new run without ledger fails closed', async (t) => {
  const dir = await tempDir(t);
  const run = await initRunViaCli(dir.path);
  for (const gate of ['G3', 'G4', 'G5']) {
    const result = await runCli([
      'check-gate',
      '--gate',
      gate,
      '--run-dir',
      run,
    ]);
    assert.equal(result.status, 1, result.stdout);
    assert.ok(result.stdout.includes('coverage-obligation-ir'));
  }
});

function copyV2Sources(run: string, includeEvidence = true): void {
  const skip = new Set([
    'coverage-obligation-ir.json',
    'review-obligations.json',
    'review-input-manifest.json',
  ]);
  if (!includeEvidence) {
    for (const name of [
      'test-point-ir.json',
      'test-case-ir.json',
      'review-report.json',
    ]) {
      skip.add(name);
    }
  }
  const sourceDir = join(GOLDEN_V2, 'artifacts');
  for (const name of readdirSync(sourceDir).sort()) {
    if (!name.endsWith('.json')) continue;
    if (skip.has(name)) continue;
    copyFileSync(join(sourceDir, name), join(run, 'artifacts', name));
  }
}

test('derive check review and gates', async (t) => {
  const dir = await tempDir(t);
  const run = await initRunViaCli(dir.path);
  copyV2Sources(run);

  let result = await runCli(['derive-obligations', '--run-dir', run]);
  assert.equal(result.status, 0, result.stderr);
  result = await runCli(['check-coverage', '--run-dir', run, '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout)['summary']['covered'], 12);

  result = await runCli(['sanitize-review-input', '--run-dir', run]);
  assert.equal(result.status, 0, result.stderr);
  const empty = join(dir.path, 'review-obligations.json');
  writeFileSync(
    empty,
    JSON.stringify({
      artifact_type: 'review_obligations',
      obligations: [],
    }),
    'utf8',
  );
  result = await runCli([
    'review-obligations',
    '--run-dir',
    run,
    '--input',
    empty,
  ]);
  assert.equal(result.status, 0, result.stderr);

  for (const gate of ['G3', 'G4', 'G5']) {
    result = await runCli(['check-gate', '--gate', gate, '--run-dir', run]);
    assert.equal(result.status, 0, `${gate}: ${result.stdout}`);
  }
});

function writeArtifact(run: string, name: string, data: Record<string, any>): void {
  sealArtifact(data);
  writeFileSync(join(run, 'artifacts', name), JSON.stringify(data), 'utf8');
}

function waiverEnvelope(
  waivers: Array<Record<string, any>>,
  runId = 'RUN-E2E',
): Record<string, any> {
  return {
    artifact_id: `COV-WVR-${runId}`,
    artifact_type: 'coverage_waiver',
    schema_version: '1.0',
    project_id: 'E2E',
    task_id: runId,
    source_refs: [{ document: 'coverage-waiver' }],
    created_by: 'operator',
    created_at: '2026-12-05T00:00:00Z',
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    waivers,
  };
}

/* WaiverLifecycleCliTest */
async function runWithLedger(
  tmp: string,
): Promise<{ run: string; ledger: Record<string, any> }> {
  const run = join(tmp, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-E2E',
      project_id: 'E2E',
      created_at: '2026-12-05T00:00:00Z',
      coverage_profile: 'obligation-v1',
      phases: {},
      artifacts: [],
      gates: {},
    }),
    'utf8',
  );
  copyV2Sources(run, false);
  const result = await runCli(['derive-obligations', '--run-dir', run]);
  assert.equal(result.status, 0, result.stderr);
  const ledger = (await readJson(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
  )) as Record<string, any>;
  return { run, ledger };
}

function approveWaiver(
  run: string,
  ledger: Record<string, any>,
  obligationId: string,
): Record<string, any> {
  const now = '2026-12-05T00:00:00Z';
  const request = {
    waiver_id: 'WVR-1',
    obligation_id: obligationId,
    risk_level: 'CRITICAL',
    reason_code: 'environment_unavailable',
    rationale: 'no env',
    residual_risk: 'unverified',
    residual_risk_owner: 'owner@example.com',
    compensating_verification: [
      {
        type: 'contract_test',
        description: 'mapping',
        evidence_ref: 'TC-1',
      },
    ],
    remediation_plan: {
      description: 'add env',
      target_date: '2027-01-01T00:00:00Z',
    },
    approved_by: ['qa@example.com', 'release@example.com'],
    approved_at: now,
    expires_at: '2026-12-18T00:00:00Z',
  };
  const waiver = create_waiver(request, ledger, { key: 'k', now });
  writeArtifact(run, 'coverage-waiver.json', waiverEnvelope([waiver]));
  return waiver;
}

function pendingDisposition(run: string, obligationId: string): void {
  writeArtifact(run, 'coverage-disposition-ir.json', {
    artifact_id: 'DISP-1',
    artifact_type: 'coverage_disposition_ir',
    schema_version: '1.0',
    project_id: 'E2E',
    task_id: 'RUN-E2E',
    source_refs: [{ document: 'review' }],
    created_by: 'test',
    created_at: '2026-12-05T00:00:00Z',
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    dispositions: [
      {
        obligation_id: obligationId,
        requested_disposition: 'pending',
        rationale: 'environment unavailable',
        question: 'when?',
        owner: 'product',
      },
    ],
  });
}

test('check coverage applies verified waiver idempotently', async (t) => {
  const dir = await tempDir(t);
  const { run, ledger } = await runWithLedger(dir.path);
  const obligationId = ledger['obligations'][0]['obligation_id'];
  pendingDisposition(run, obligationId);
  approveWaiver(run, ledger, obligationId);

  const env = { ATD_LEDGER_KEY: 'k' };
  const first = await runCli(
    ['check-coverage', '--run-dir', run, '--json'],
    { env },
  );
  assert.equal(first.status, 1, first.stderr);
  const firstSummary = JSON.parse(first.stdout)['summary'];
  assert.equal(firstSummary['waived'], 1);

  // 状态已变为 waived；摘要不含 status，重复运行不得误判过期。
  const second = await runCli(
    ['check-coverage', '--run-dir', run, '--json'],
    { env },
  );
  const secondSummary = JSON.parse(second.stdout)['summary'];
  assert.equal(secondSummary['waived'], 1);
  assert.equal(secondSummary['stale'], 0);
});

test('check coverage fails closed without key', async (t) => {
  const dir = await tempDir(t);
  const { run, ledger } = await runWithLedger(dir.path);
  const obligationId = ledger['obligations'][0]['obligation_id'];
  pendingDisposition(run, obligationId);
  approveWaiver(run, ledger, obligationId);
  const result = await runCli(['check-coverage', '--run-dir', run], {
    env: { ATD_LEDGER_KEY: '' },
  });
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('ATD_LEDGER_KEY'));
});

test('waiver without prior disposition is not applied', async (t) => {
  const dir = await tempDir(t);
  const { run, ledger } = await runWithLedger(dir.path);
  const obligationId = ledger['obligations'][0]['obligation_id'];
  approveWaiver(run, ledger, obligationId);
  const result = await runCli(
    ['check-coverage', '--run-dir', run, '--json'],
    { env: { ATD_LEDGER_KEY: 'k' } },
  );
  const summary = JSON.parse(result.stdout)['summary'];
  assert.equal(summary['waived'], 0);
});

test('source change invalidates waived obligation', async (t) => {
  const dir = await tempDir(t);
  const { run, ledger } = await runWithLedger(dir.path);
  const obligationId = ledger['obligations'][0]['obligation_id'];
  pendingDisposition(run, obligationId);
  approveWaiver(run, ledger, obligationId);
  const env = { ATD_LEDGER_KEY: 'k' };
  await runCli(['check-coverage', '--run-dir', run, '--json'], { env });

  const requirementPath = join(run, 'artifacts', 'requirement-ir.json');
  const requirement = JSON.parse(
    readFileSync(requirementPath, 'utf8'),
  ) as Record<string, any>;
  requirement['content_hash'] = 'sha256:' + 'f'.repeat(64);
  writeFileSync(requirementPath, JSON.stringify(requirement), 'utf8');
  const result = await runCli(
    ['check-coverage', '--run-dir', run, '--json'],
    { env },
  );
  const summary = JSON.parse(result.stdout)['summary'];
  assert.ok(summary['stale'] >= 1);
  assert.equal(summary['waived'], 0);
});
