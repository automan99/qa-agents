import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { evaluate_run } from '../evaluate.js';
import { repoPath, runCli, tempDir } from './helpers.js';

const MANIFEST = repoPath('evaluation', 'golden-dataset', 'manifest.yaml');

async function loadFullArtifacts(): Promise<Record<string, any>> {
  // W6 负责 test_full_pipeline；迁移期通过动态导入避免类型检查耦合。
  const specifier = './test_full_pipeline.test.js';
  const module = (await import(specifier)) as any;
  return module.full_artifacts();
}

const FILES: Record<string, string> = {
  requirement_ir: 'requirement-ir.json',
  business_rule_ir: 'business-rule-ir.json',
  requirement_quality_report: 'requirement-quality-report.json',
  conflict_ir: 'conflict-ir.json',
  experience_context: 'experience-context.json',
  strategy_ir: 'strategy-ir.json',
  test_model_ir: 'test-model-ir.json',
  test_point_ir: 'test-point-ir.json',
  test_case_ir: 'test-case-ir.json',
  risk_ir: 'risk-ir.json',
  review_report: 'review-report.json',
};

async function write_run(runDir: string): Promise<void> {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  mkdirSync(join(runDir, 'final'), { recursive: true });
  const artifacts = await loadFullArtifacts();
  for (const [artifactType, data] of Object.entries(artifacts)) {
    writeFileSync(
      join(runDir, 'artifacts', FILES[artifactType]),
      JSON.stringify(data),
      'utf8',
    );
  }
}

test('v2 run without ledger fails eval', async (t) => {
  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  await write_run(runDir);
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({ coverage_profile: 'obligation-v1' }),
    'utf8',
  );
  const result = evaluate_run(
    runDir,
    {
      obligation_disposition_completeness_min: 1.0,
      obligation_evidence_coverage_min: 0.9,
      critical_obligation_evidence_coverage_min: 1.0,
      risk_closure_min: 1.0,
    },
  );
  assert.equal(result['status'], 'fail');
  assert.equal(
    (result['failures'] as string[]).some((failure) => failure.includes('coverage_obligation_ir')),
    true,
  );
  assert.equal(result['metrics']['obligation_evidence_coverage'], 0.0);
});

test('eval passes complete run', async (t) => {
  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  await write_run(runDir);
  const result = evaluate_run(runDir, {
    required_artifacts: ['requirement_ir', 'test_case_ir'],
    requirement_coverage_min: 1.0,
    duplicate_rate_max: 0.0,
  });
  assert.equal(result['status'], 'pass', result['failures']);
  assert.equal(result['metrics']['requirement_coverage'], 1.0);
});

test('eval fails threshold', async (t) => {
  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  await write_run(runDir);
  const result = evaluate_run(runDir, { requirement_coverage_min: 1.5 });
  assert.equal(result['status'], 'fail');
  assert.equal(
    (result['failures'] as string[]).some((failure) => failure.includes('requirement_coverage')),
    true,
  );
});

test('eval fails missing artifact', async (t) => {
  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  const result = evaluate_run(runDir, { required_artifacts: ['requirement_ir'] });
  assert.equal(result['status'], 'fail');
  assert.equal(
    (result['failures'] as string[]).some((failure) => failure.includes('requirement_ir')),
    true,
  );
});

test('cli eval writes report', async (t) => {
  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  await write_run(runDir);
  const thresholds = join(tmp.path, 'thresholds.json');
  writeFileSync(
    thresholds,
    JSON.stringify({
      required_artifacts: ['requirement_ir'],
      requirement_coverage_min: 1.0,
    }),
    'utf8',
  );
  const result = await runCli([
    'eval',
    '--run-dir',
    runDir,
    '--thresholds',
    thresholds,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(
    readFileSync(join(runDir, 'final', 'eval-report.json'), 'utf8'),
  );
  assert.equal(report['status'], 'pass');
});

test('golden manifest exists', () => {
  assert.equal(existsSync(MANIFEST), true);
});
