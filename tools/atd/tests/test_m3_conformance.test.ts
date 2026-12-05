import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { evaluate_run } from '../evaluate.js';
import { loadExperience, selectExperience } from '../experience.js';
import { repoPath, tempDir } from './helpers.js';
import { FILES, full_artifacts } from './test_full_pipeline.test.js';

function writeArtifacts(runDir: string, artifacts: Record<string, unknown>): void {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  mkdirSync(join(runDir, 'final'));
  for (const [artifactType, data] of Object.entries(artifacts)) {
    writeFileSync(
      join(runDir, 'artifacts', FILES[artifactType]),
      JSON.stringify(data),
      'utf8',
    );
  }
}

test('metrics and eval pass complete run', async (t) => {
  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  writeArtifacts(runDir, full_artifacts());
  const result = evaluate_run(runDir, {
    required_artifacts: ['requirement_ir', 'test_point_ir', 'test_case_ir'],
    requirement_coverage_min: 1.0,
    test_point_coverage_min: 1.0,
    duplicate_rate_max: 0.0,
    traceability_completeness_min: 1.0,
  });
  assert.equal(result['status'], 'pass', JSON.stringify(result['failures']));
  assert.equal(Number(result['metrics']['requirement_coverage']), 1.0);
});

test('duplicate cases fail duplicate threshold', async (t) => {
  const tmp = await tempDir(t);
  const artifacts = full_artifacts();
  const testCaseIr = artifacts['test_case_ir'];
  const cases = testCaseIr['test_cases'] as Array<Record<string, unknown>>;
  cases.push({ ...cases[0] });
  const runDir = join(tmp.path, 'run');
  writeArtifacts(runDir, artifacts);
  const result = evaluate_run(runDir, { duplicate_rate_max: 0.0 });
  assert.equal(result['status'], 'fail');
  assert.ok(Number(result['metrics']['duplicate_rate']) > 0.0);
});

test('experience selection from repo assets', () => {
  const experiences = loadExperience(repoPath('experience'));
  const selected = selectExperience(
    [
      {
        id: 'REQ-X',
        title: 'Minimum order amount',
        description: 'amount boundary',
      },
    ],
    experiences,
  );
  assert.ok(
    selected.some((item) => item['id'] === 'EXP-AMOUNT-001'),
    JSON.stringify(selected.map((item) => item['id'])),
  );
  for (const item of selected) {
    assert.ok(!('test_cases' in item));
    assert.ok(
      ['pattern_only', 'heuristic_only', 'reference_only'].includes(
        String(item['reuse_policy']),
      ),
    );
  }
});

test('golden fixtures exist', async () => {
  const { existsSync } = await import('node:fs');
  assert.ok(existsSync(repoPath('conformance/fixtures/FX-001/prd.md')));
  assert.ok(existsSync(repoPath('conformance/fixtures/FX-002/prd.md')));
});
