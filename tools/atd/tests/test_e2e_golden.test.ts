import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { verifyContentHash } from '../lifecycle.js';
import { repoPath, runCli, runScript, tempDir } from './helpers.js';
import { FILES, full_artifacts } from './test_full_pipeline.test.js';

const CORPUS = repoPath('evaluation', 'golden-dataset', 'corpus.yaml');
const THRESHOLDS = repoPath('evaluation', 'thresholds.json');

test('corpus contains 20 to 30 documents', () => {
  const corpus = parseYaml(readFileSync(CORPUS, 'utf8'));
  const samples: Array<Record<string, any>> = corpus['samples'];
  let documents = 0;
  const ids = new Set<string>();
  for (const entry of samples) {
    assert.ok(!ids.has(entry['id']), entry['id']);
    ids.add(entry['id']);
    if (entry['kind'] === 'automation') {
      // 自动化样本由 run_golden_eval 评估，不作为文档计入语料。
      continue;
    }
    if (entry['kind'] === 'design') {
      documents += 1;
      assert.ok(
        existsSync(join(CORPUS, '..', entry['path'])),
        entry['id'],
      );
    } else {
      documents += 2;
      assert.ok(existsSync(join(CORPUS, '..', entry['old_path'])), entry['id']);
      assert.ok(existsSync(join(CORPUS, '..', entry['new_path'])), entry['id']);
    }
  }
  assert.ok(documents >= 20);
  assert.ok(documents <= 30);
  assert.ok(samples.length >= 20);
  assert.ok(samples.length <= 30);
  const designCount = samples.filter(
    (entry) => entry['kind'] === 'design',
  ).length;
  const changeCount = samples.filter(
    (entry) => entry['kind'] === 'change',
  ).length;
  const automationCount = samples.filter(
    (entry) => entry['kind'] === 'automation',
  ).length;
  assert.equal(samples.length, designCount + changeCount + automationCount);
});

test('golden runner passes', async () => {
  const result = await runScript('evaluation/run_golden.ts', []);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  const corpus = parseYaml(readFileSync(CORPUS, 'utf8'));
  const entries = corpus['samples'].filter(
    (entry: Record<string, unknown>) =>
      entry['kind'] === 'design' || entry['kind'] === 'change',
  );
  const designSamples = entries.filter(
    (entry: Record<string, unknown>) => entry['kind'] === 'design',
  ).length;
  const changeSamples = entries.filter(
    (entry: Record<string, unknown>) => entry['kind'] === 'change',
  ).length;
  assert.equal(report['samples'], entries.length);
  assert.equal(report['documents'], designSamples + 2 * changeSamples);
  assert.equal(report['design_samples'], designSamples);
  assert.equal(report['change_samples'], changeSamples);
});

test('corpus expectations are present for every sample', () => {
  const corpus = parseYaml(readFileSync(CORPUS, 'utf8'));
  for (const entry of corpus['samples']) {
    if (entry['kind'] === 'automation') continue;
    const expectations = entry['expectations'];
    assert.ok(
      typeof expectations === 'object' && expectations !== null,
      entry['id'],
    );
    assert.ok(Object.keys(expectations).length > 0, entry['id']);
    if (entry['kind'] === 'design') {
      assert.ok('required_terms' in expectations, entry['id']);
      assert.ok('required_numbers' in expectations, entry['id']);
    } else {
      assert.ok('new_terms' in expectations, entry['id']);
    }
  }
});

test('golden runner enforces expectations', async (t) => {
  const tmp = await tempDir(t);
  const root = tmp.path;
  writeFileSync(
    join(root, 'requirement.md'),
    '# Sample\nonly content',
    'utf8',
  );
  const corpus = join(root, 'corpus.yaml');
  writeFileSync(
    corpus,
    "version: '1.0'\n" +
      'samples:\n' +
      '  - id: EXP-1\n' +
      '    kind: design\n' +
      '    domain: sample\n' +
      '    path: requirement.md\n' +
      '    description: expectation check\n' +
      '    expectations:\n' +
      '      required_terms: [absent_term]\n' +
      '      required_numbers: []\n',
    'utf8',
  );
  const result = await runScript('evaluation/run_golden.ts', [
    '--corpus',
    corpus,
  ]);
  assert.notEqual(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.ok(
    report['errors'].some((error: string) => error.includes('absent_term')),
    JSON.stringify(report['errors']),
  );
});

test('reference run passes golden eval', async () => {
  const result = await runScript('evaluation/run_golden_eval.ts', [
    '--corpus',
    CORPUS,
    '--runs-root',
    repoPath('evaluation', 'golden-dataset', 'reference'),
    '--sample',
    'ORD-001',
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['evaluated'], 1);
  assert.equal(report['details']['ORD-001']['gates']['G4'], 'pass');
});

test('change reference passes golden eval', async () => {
  const result = await runScript('evaluation/run_golden_eval.ts', [
    '--corpus',
    CORPUS,
    '--runs-root',
    repoPath('evaluation', 'golden-dataset', 'reference'),
    '--sample',
    'ORD-002',
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['evaluated'], 1);
  assert.equal(report['details']['ORD-002']['gates']['C-G1'], 'pass');
  assert.equal(report['details']['ORD-002']['gates']['C-G4'], 'pass');
});

test('cli end to end on golden sample', async (t) => {
  const tmp = await tempDir(t);
  const root = tmp.path;
  const doc = repoPath(
    'evaluation',
    'golden-dataset',
    'requirements',
    'ORD-001.md',
  );

  let result = await runCli([
    'init-run',
    '--root',
    join(root, '.atd'),
    '--project',
    'GOLD',
    '--run-id',
    'RUN-E2E',
    '--doc',
    doc,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const runDir = result.stdout.trim();

  // 该端到端用例使用 schema 1.0 的历史夹具；显式标记为 legacy，
  // 验证旧运行在新默认 obligation-v1 之外仍能通过原有门禁。
  const runPath = join(runDir, 'run.json');
  const run = JSON.parse(readFileSync(runPath, 'utf8'));
  run['coverage_profile'] = 'legacy';
  writeFileSync(runPath, JSON.stringify(run), 'utf8');

  result = await runCli([
    'parse-docs',
    '--run-dir',
    runDir,
    '--doc',
    doc,
    '--document-id',
    'ORD-001',
    '--version',
    'v1',
  ]);
  assert.equal(result.status, 0, result.stderr);

  const artifacts = full_artifacts();
  for (const [artifactType, filename] of Object.entries(FILES)) {
    writeFileSync(
      join(runDir, 'artifacts', filename),
      JSON.stringify(artifacts[artifactType]),
      'utf8',
    );
  }

  result = await runCli(['validate', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  result = await runCli(['build-traceability', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stderr);

  for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5']) {
    result = await runCli(['check-gate', '--gate', gate, '--run-dir', runDir]);
    assert.equal(result.status, 0, `${gate}: ${result.stdout}`);
  }

  result = await runCli(['render-doc', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(runDir, 'final', 'acceptance-test-design.md')));

  result = await runCli([
    'eval',
    '--run-dir',
    runDir,
    '--thresholds',
    THRESHOLDS,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const caseIr = join(runDir, 'artifacts', 'test-case-ir.json');
  for (const target of ['validating', 'review_pending']) {
    result = await runCli([
      'transition-artifact',
      '--run-dir',
      runDir,
      '--artifact',
      caseIr,
      '--to',
      target,
    ]);
    assert.equal(result.status, 0, result.stderr);
  }
  result = await runCli([
    'transition-artifact',
    '--run-dir',
    runDir,
    '--artifact',
    caseIr,
    '--to',
    'approved',
    '--quality-status',
    'passed',
  ]);
  assert.equal(result.status, 0, result.stderr);
  result = await runCli([
    'transition-artifact',
    '--run-dir',
    runDir,
    '--artifact',
    caseIr,
    '--to',
    'published',
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = await runCli(['verify-lifecycle', '--run-dir', runDir]);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const baseline = join(root, 'baseline');
  result = await runCli([
    'publish-baseline',
    '--run-dir',
    runDir,
    '--baseline-dir',
    baseline,
  ]);
  assert.equal(result.status, 0, result.stderr);

  result = await runCli([
    'verify-lifecycle',
    '--run-dir',
    runDir,
    '--baseline-dir',
    baseline,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const published = JSON.parse(
    readFileSync(join(baseline, 'artifacts', 'test-case-ir.json'), 'utf8'),
  );
  assert.equal(published['status'], 'published');
  assert.deepEqual(verifyContentHash(published), []);
});
