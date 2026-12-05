import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { build_ledger } from '../coverage.js';
import { evaluate_run } from '../evaluate.js';
import { compute_design_metrics } from '../metrics.js';
import { repoPath, runScript, tempDir } from './helpers.js';
import { FILES, full_artifacts } from './test_full_pipeline.test.js';

const TRAPS = repoPath('evaluation', 'golden-dataset', 'coverage-traps');
const THRESHOLDS = repoPath('evaluation', 'thresholds.json');

// 指标名 → evaluation/thresholds.json 中的默认阈值键。
const THRESHOLD_KEYS: Record<string, string> = {
  obligation_disposition_completeness: 'obligation_disposition_completeness_min',
  obligation_evidence_coverage: 'obligation_evidence_coverage_min',
  critical_obligation_evidence_coverage: 'critical_obligation_evidence_coverage_min',
  risk_closure_weighted: 'risk_closure_min',
};

function passing_self_check(): any {
  const result: any = {};
  for (const key of [
    'correctness',
    'feasibility',
    'necessity',
    'understandability',
    'traceability',
    'consistency',
    'precision',
    'completeness',
    'conciseness',
  ]) {
    result[key] = { status: 'pass', note: key };
  }
  return result;
}

function empty_traceability(): any {
  return {
    nodes: [],
    coverage: {
      requirements: { total: 0, covered: 0 },
      test_points: { total: 0, covered: 0 },
      test_cases: { total: 0 },
    },
    orphans: { business_rules: [], test_points: [], test_cases: [] },
  };
}

function obligation(
  obligationId: string,
  options: {
    status?: string;
    risk?: string;
    family?: string;
    item?: string;
    origin?: string;
  } = {},
): any {
  const {
    status = 'uncovered',
    risk = 'HIGH',
    family = 'boundary',
    item = 'min',
    origin = 'catalog',
  } = options;
  return {
    obligation_id: obligationId,
    origin,
    family,
    dimension_id: 'DIM',
    coverage_item: item,
    technique: 'test',
    target: { type: 'requirement', id: 'REQ-1' },
    risk_level: risk,
    required_evidence: [
      { field: 'expected_outcome', match: 'non_empty' },
    ],
    source_refs: [{ document: 'PRD-1' }],
    status,
    covered_by: {
      test_point_ids: status === 'point_covered' ? ['TP-1'] : [],
      test_case_ids: status === 'covered' ? ['TC-1'] : [],
    },
    disposition: null,
  };
}

function ledger_of(...obligations: any[]): any {
  return build_ledger(obligations, {}, { catalog_version: '1.0.0' });
}

// ---- CoverageMetricsTest ---------------------------------------------------

test('obligation metrics are added', () => {
  const ledger = ledger_of(
    obligation('COB-1', { status: 'covered', risk: 'CRITICAL', item: 'min' }),
    obligation('COB-2', { status: 'pending', risk: 'HIGH', item: 'max' }),
  );
  const metrics = compute_design_metrics(
    { coverage_obligation_ir: ledger },
    {
      coverage: {
        requirements: { total: 0, covered: 0 },
        test_points: { total: 0, covered: 0 },
        test_cases: { total: 0 },
      },
      orphans: {
        business_rules: [],
        test_points: [],
        test_cases: [],
      },
      nodes: [],
    },
  );
  assert.equal(metrics['obligation_total'], 2);
  // spec §6.5：pending 计入处置完整性。
  assert.equal(metrics['obligation_disposition_completeness'], 1.0);
  assert.equal(metrics['obligation_evidence_coverage'], 0.5);
  assert.equal(metrics['point_obligation_coverage'], 0.5);
  assert.equal(metrics['stale_obligations'], 0);
});

test('risk weighted and critical coverage', () => {
  const ledger = ledger_of(
    obligation('COB-C', { status: 'covered', risk: 'CRITICAL', item: 'a' }),
    obligation('COB-H', { status: 'covered', risk: 'HIGH', item: 'b' }),
    obligation('COB-M', { status: 'uncovered', risk: 'MEDIUM', item: 'c' }),
  );
  const metrics = compute_design_metrics(
    { coverage_obligation_ir: ledger }, empty_traceability(),
  );
  // 覆盖权重 (4 + 3) / (4 + 3 + 2) = 0.7778。
  assert.equal(metrics['risk_coverage_weighted'], 0.7778);
  // 闭环只看 CRITICAL/HIGH：(4 + 3) / (4 + 3) = 1.0，MEDIUM 不参与。
  assert.equal(metrics['risk_closure_weighted'], 1.0);
  assert.equal(metrics['critical_obligation_evidence_coverage'], 1.0);
  assert.equal(metrics['obligation_coverage_by_risk_tier']['CRITICAL']['covered'], 1);
  assert.equal(metrics['obligation_coverage_by_family']['boundary']['total'], 3);
});

test('empty ledger uses one for zero denominators', () => {
  const metrics = compute_design_metrics({}, empty_traceability());
  for (const key of [
    'obligation_disposition_completeness',
    'point_obligation_coverage',
    'obligation_evidence_coverage',
    'tuple_coverage',
    'risk_coverage_weighted',
    'risk_closure_weighted',
    'critical_obligation_evidence_coverage',
    'case_quality_machine_checks_pass_rate',
  ]) {
    assert.equal(metrics[key], 1.0, key);
  }
  assert.equal(metrics['obligation_total'], 0);
  assert.deepEqual(metrics['obligation_coverage_by_family'], {});
  assert.deepEqual(metrics['waiver_count_by_risk'], {});
  assert.equal(metrics['waiver_age_days_max'], 0);
  assert.equal(metrics['waivers_expiring_within_30d'], 0);
});

test('waiver metrics report age and expiry', () => {
  const waivedA = obligation('COB-WA-H', { status: 'waived', risk: 'HIGH' });
  waivedA['disposition'] = {
    requested: 'waiver',
    waiver_id: 'WV-1',
    expires_at: '2026-12-20T00:00:00Z',
  };
  const waivedB = obligation('COB-WA-C', { status: 'waived', risk: 'CRITICAL' });
  waivedB['disposition'] = {
    requested: 'waiver',
    waiver_id: 'WV-2',
    expires_at: '2027-06-01T00:00:00Z',
  };
  const ledger = ledger_of(waivedA, waivedB);
  ledger['created_at'] = '2026-12-05T00:00:00Z';
  const artifacts = {
    coverage_obligation_ir: ledger,
    coverage_waiver: {
      waivers: [
        {
          waiver_id: 'WV-1',
          obligation_id: 'COB-WA-H',
          approved_at: '2026-11-25T00:00:00Z',
          expires_at: '2026-12-20T00:00:00Z',
        },
        {
          waiver_id: 'WV-2',
          obligation_id: 'COB-WA-C',
          approved_at: '2026-12-01T00:00:00Z',
          expires_at: '2027-06-01T00:00:00Z',
        },
      ],
    },
  };
  const metrics = compute_design_metrics(artifacts, empty_traceability());
  assert.deepEqual(metrics['waiver_count_by_risk'], { CRITICAL: 1, HIGH: 1 });
  assert.equal(metrics['waiver_age_days_max'], 10);
  assert.equal(metrics['waivers_expiring_within_30d'], 1);
});

test('waiver metrics include na held waiver', () => {
  const na = obligation('COB-NA-C', { status: 'not_applicable', risk: 'CRITICAL' });
  na['disposition'] = {
    requested: 'not_applicable',
    confirmed: true,
    expires_at: '2026-12-20T00:00:00Z',
  };
  const ledger = ledger_of(na);
  ledger['created_at'] = '2026-12-05T00:00:00Z';
  const artifacts = {
    coverage_obligation_ir: ledger,
    coverage_waiver: {
      waivers: [
        {
          waiver_id: 'WV-NA',
          obligation_id: 'COB-NA-C',
          approved_by: ['qa-lead'],
          approved_at: '2026-11-25T00:00:00Z',
          expires_at: '2026-12-20T00:00:00Z',
        },
      ],
    },
  };
  const metrics = compute_design_metrics(artifacts, empty_traceability());
  assert.deepEqual(metrics['waiver_count_by_risk'], { CRITICAL: 1 });
  assert.equal(metrics['waiver_age_days_max'], 10);
  assert.equal(metrics['waivers_expiring_within_30d'], 1);
});

test('waiver age ignores epoch generated at', () => {
  const older = obligation('COB-WA-H', { status: 'waived', risk: 'HIGH' });
  older['disposition'] = {
    requested: 'waiver',
    waiver_id: 'WV-1',
    expires_at: '2027-06-01T00:00:00Z',
  };
  const newer = obligation('COB-WA-C', { status: 'waived', risk: 'CRITICAL' });
  newer['disposition'] = {
    requested: 'waiver',
    waiver_id: 'WV-2',
    expires_at: '2027-06-01T00:00:00Z',
  };
  const ledger = ledger_of(older, newer);
  delete ledger['created_at'];
  // build_ledger 的 generated_at 是 epoch，不得作为年龄基线。
  assert.equal(ledger['generated_at'], '1970-01-01T00:00:00Z');
  const artifacts = {
    coverage_obligation_ir: ledger,
    coverage_waiver: {
      waivers: [
        {
          waiver_id: 'WV-1',
          obligation_id: 'COB-WA-H',
          approved_at: '2026-11-25T00:00:00Z',
        },
        {
          waiver_id: 'WV-2',
          obligation_id: 'COB-WA-C',
          approved_at: '2026-12-05T00:00:00Z',
        },
      ],
    },
  };
  const metrics = compute_design_metrics(artifacts, empty_traceability());
  // 以 max(approved_at)=2026-12-05 为基线；旧 waiver 年龄 10 天。
  assert.equal(metrics['waiver_age_days_max'], 10);
});

test('case quality machine checks pass rate', () => {
  const first = passing_self_check();
  const second = passing_self_check();
  second['precision'] = { status: 'fail' };
  const artifacts = {
    test_case_ir: {
      test_cases: [
        { case_id: 'TC-1', quality_self_check: first },
        { case_id: 'TC-2', quality_self_check: second },
      ],
    },
  };
  let metrics = compute_design_metrics(artifacts, empty_traceability());
  assert.equal(metrics['case_quality_machine_checks_pass_rate'], 0.5);

  // 只填一项 pass 不能代表九项自检通过。
  const subset = {
    test_case_ir: {
      test_cases: [
        {
          case_id: 'TC-3',
          quality_self_check: {
            correctness: { status: 'pass' },
          },
        },
      ],
    },
  };
  metrics = compute_design_metrics(subset, empty_traceability());
  assert.equal(metrics['case_quality_machine_checks_pass_rate'], 0.0);

  const legacy = {
    test_case_ir: { test_cases: [{ case_id: 'TC-1' }] },
  };
  metrics = compute_design_metrics(legacy, empty_traceability());
  assert.equal(metrics['case_quality_machine_checks_pass_rate'], 1.0);
});

test('reviewer obligation metrics', () => {
  const ledger = ledger_of(
    obligation('COB-DESIGN', { status: 'covered', risk: 'HIGH' }),
    obligation('COB-REV-1', { status: 'uncovered', risk: 'HIGH', origin: 'reviewer' }),
    obligation('COB-REV-2', { status: 'covered', risk: 'HIGH', origin: 'reviewer' }),
  );
  const metrics = compute_design_metrics(
    { coverage_obligation_ir: ledger }, empty_traceability(),
  );
  assert.equal(metrics['reviewer_obligations_added'], 2);
  assert.equal(metrics['reviewer_obligations_unaddressed'], 1);
});

// ---- EvaluateThresholdTest -------------------------------------------------

function write_run(
  root: string,
  ledger: any,
  cases: any[] | null = null,
  waivers: any[] | null = null,
): string {
  const runDir = join(root, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  writeFileSync(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({ artifact_type: 'coverage_obligation_ir', ...ledger }),
    'utf8',
  );
  if (cases !== null) {
    writeFileSync(
      join(runDir, 'artifacts', 'test-case-ir.json'),
      JSON.stringify({ artifact_type: 'test_case_ir', test_cases: cases }),
      'utf8',
    );
  }
  if (waivers !== null) {
    writeFileSync(
      join(runDir, 'artifacts', 'coverage-waiver.json'),
      JSON.stringify({ artifact_type: 'coverage_waiver', waivers }),
      'utf8',
    );
  }
  return runDir;
}

function coverage_thresholds(): any {
  const defaults = JSON.parse(readFileSync(THRESHOLDS, 'utf8'));
  const keys = new Set([...Object.values(THRESHOLD_KEYS), 'case_quality_machine_checks_min']);
  const result: any = {};
  for (const key of keys) result[key] = defaults[key];
  return result;
}

test('uncovered obligation fails default thresholds', async (t) => {
  const defaults = coverage_thresholds();
  const ledger = ledger_of(
    obligation('COB-1', { status: 'covered', risk: 'CRITICAL', item: 'a' }),
    obligation('COB-2', { status: 'uncovered', risk: 'CRITICAL', item: 'b' }),
  );
  const tmp = await tempDir(t);
  const runDir = write_run(tmp.path, ledger);
  const result = evaluate_run(runDir, defaults);
  assert.equal(result['status'], 'fail');
  const failures = result['failures'].join(' ');
  assert.match(failures, /obligation_disposition_completeness/);
  assert.match(failures, /obligation_evidence_coverage/);
  assert.match(failures, /critical_obligation_evidence_coverage/);
  assert.match(failures, /risk_closure_weighted/);
});

test('waiver keeps risk closure and passes', async (t) => {
  const thresholds = coverage_thresholds();
  const waived = obligation('COB-2', { status: 'waived', risk: 'HIGH', item: 'b' });
  waived['disposition'] = {
    requested: 'waiver',
    waiver_id: 'WV-1',
    expires_at: '2027-06-01T00:00:00Z',
  };
  const ledger = ledger_of(
    obligation('COB-1', { status: 'covered', risk: 'HIGH', item: 'a' }),
    waived,
  );
  const tmp = await tempDir(t);
  const runDir = write_run(tmp.path, ledger);
  const result = evaluate_run(runDir, thresholds);
  assert.equal(result['status'], 'pass', result['failures']);
  assert.equal(result['metrics']['risk_coverage_weighted'], 0.5);
  assert.equal(result['metrics']['risk_closure_weighted'], 1.0);
});

test('na with waiver keeps high risk closure', async (t) => {
  const thresholds = coverage_thresholds();
  const na = obligation('COB-NA', { status: 'not_applicable', risk: 'HIGH', item: 'b' });
  // reconcile 可能剥离 waiver_id；闭环与 waiver 统计应回退到产物 obligation_id。
  na['disposition'] = { requested: 'not_applicable', confirmed: true };
  const ledger = ledger_of(
    obligation('COB-1', { status: 'covered', risk: 'HIGH', item: 'a' }),
    na,
  );
  const waivers = [
    {
      waiver_id: 'WV-1',
      obligation_id: 'COB-NA',
      risk_level: 'HIGH',
      approved_by: ['qa-lead'],
      approved_at: '2026-12-01T00:00:00Z',
      expires_at: '2027-06-01T00:00:00Z',
    },
  ];
  const tmp = await tempDir(t);
  const runDir = write_run(tmp.path, ledger, null, waivers);
  const result = evaluate_run(runDir, thresholds);
  assert.equal(result['status'], 'pass', result['failures']);
  assert.equal(result['metrics']['risk_closure_weighted'], 1.0);
  assert.deepEqual(result['metrics']['waiver_count_by_risk'], { HIGH: 1 });
});

test('pending high risk fails closure', async (t) => {
  const thresholds = coverage_thresholds();
  const ledger = ledger_of(
    obligation('COB-1', { status: 'covered', risk: 'HIGH', item: 'a' }),
    obligation('COB-2', { status: 'pending', risk: 'HIGH', item: 'b' }),
  );
  const tmp = await tempDir(t);
  const runDir = write_run(tmp.path, ledger);
  const result = evaluate_run(runDir, thresholds);
  assert.equal(result['status'], 'fail');
  assert.ok(result['metrics']['risk_closure_weighted'] < 1.0);
  assert.equal(
    (result['failures'] as string[]).some((item) => item.includes('risk_closure_weighted')),
    true,
  );
});

test('medium pending allowed by evidence and closure', async (t) => {
  const thresholds = coverage_thresholds();
  const obligations = Array.from({ length: 9 }, (_item, index) =>
    obligation(`COB-M${index}`, { status: 'covered', risk: 'MEDIUM', item: `m${index}` }),
  );
  obligations.push(obligation('COB-M9', { status: 'pending', risk: 'MEDIUM', item: 'm9' }));
  const ledger = ledger_of(...obligations);
  const tmp = await tempDir(t);
  const runDir = write_run(tmp.path, ledger);
  const result = evaluate_run(runDir, thresholds);
  assert.equal(result['status'], 'pass', result['failures']);
  assert.equal(result['metrics']['obligation_evidence_coverage'], 0.9);
  assert.equal(result['metrics']['risk_closure_weighted'], 1.0);
});

test('complete obligations pass', async (t) => {
  const defaults = coverage_thresholds();
  const ledger = ledger_of(
    obligation('COB-1', { status: 'covered', risk: 'CRITICAL', item: 'a' }),
  );
  const tmp = await tempDir(t);
  const runDir = write_run(tmp.path, ledger);
  const result = evaluate_run(runDir, defaults);
  assert.equal(result['status'], 'pass', result['failures']);
});

test('case quality threshold', async (t) => {
  const defaults = coverage_thresholds();
  const ledger = ledger_of(
    obligation('COB-1', { status: 'covered', risk: 'LOW', item: 'a' }),
  );
  const cases = [
    { case_id: 'TC-1', quality_self_check: { necessity: { status: 'fail' } } },
  ];
  const tmp = await tempDir(t);
  const runDir = write_run(tmp.path, ledger, cases);
  const result = evaluate_run(runDir, defaults);
  assert.equal(
    (result['failures'] as string[]).some((item) => item.includes('case_quality_machine_checks')),
    true,
  );
});

// ---- GoldenTrapTest --------------------------------------------------------

test('five trap fixtures exist', () => {
  const trapDirs = readdirDirectories(TRAPS);
  assert.equal(trapDirs.length, 5, trapDirs.map((path) => path.split('/').pop()).join(','));
});

test('manifest matches trap samples', () => {
  const manifest: any = parseYaml(
    readFileSync(repoPath('evaluation', 'golden-dataset', 'manifest.yaml'), 'utf8'),
  );
  const entries: Record<string, any> = {};
  for (const entry of manifest['coverage_traps']) entries[entry['id']] = entry;
  for (const trapDir of readdirDirectories(TRAPS)) {
    const sample: any = parseYaml(readFileSync(join(trapDir, 'sample.yaml'), 'utf8'));
    const entry = entries[sample['id']];
    assert.equal(
      fileExists(repoPath('evaluation', 'golden-dataset', entry['sample_path'])),
      true,
    );
    assert.equal(
      fileExists(repoPath('evaluation', 'golden-dataset', entry['artifact_path'])),
      true,
    );
    assert.deepEqual(
      entry['expected_failures'],
      sample['coverage_expectations']['expected_threshold_failures'],
      sample['id'],
    );
  }
});

test('traps violate expected thresholds', () => {
  const defaults = JSON.parse(readFileSync(THRESHOLDS, 'utf8'));
  const families = new Set<string>();
  for (const trapDir of readdirDirectories(TRAPS)) {
    const sample: any = parseYaml(readFileSync(join(trapDir, 'sample.yaml'), 'utf8'));
    const expectations = sample['coverage_expectations'];
    const ledger = JSON.parse(
      readFileSync(join(trapDir, 'artifacts', 'coverage-obligation-ir.json'), 'utf8'),
    );
    const metrics = compute_design_metrics(
      { coverage_obligation_ir: ledger }, empty_traceability(),
    );
    assert.ok(
      metrics['obligation_total'] >= expectations['obligation_count_min'],
      sample['id'],
    );
    assert.equal(
      expectations['required_families'].every((family: string) =>
        family in metrics['obligation_coverage_by_family'],
      ),
      true,
      sample['id'],
    );
    const criticalAllCovered = metrics['critical_obligation_evidence_coverage'] >= 1.0;
    assert.equal(
      criticalAllCovered,
      expectations['critical_obligations_all_covered'],
      sample['id'],
    );
    assert.ok(
      metrics['obligation_disposition_completeness'] < expectations['disposition_completeness'],
      sample['id'],
    );
    for (const metricName of expectations['expected_threshold_failures']) {
      assert.equal(metricName in THRESHOLD_KEYS, true, sample['id']);
      assert.ok(
        metrics[metricName] < defaults[THRESHOLD_KEYS[metricName]],
        `${sample['id']}:${metricName}`,
      );
    }
    for (const family of Object.keys(metrics['obligation_coverage_by_family'])) {
      families.add(family);
    }
  }
  // 5 个陷阱应覆盖全部要求的族。
  for (const family of ['state', 'permission', 'time', 'interface', 'decision']) {
    assert.equal(families.has(family), true);
  }
});

test('reviewer trap has unaddressed reviewer obligations', () => {
  const trapDir = join(TRAPS, 'TRAP-REVIEW-001');
  const sample: any = parseYaml(readFileSync(join(trapDir, 'sample.yaml'), 'utf8'));
  const ledger = JSON.parse(
    readFileSync(join(trapDir, 'artifacts', 'coverage-obligation-ir.json'), 'utf8'),
  );
  const metrics = compute_design_metrics(
    { coverage_obligation_ir: ledger }, empty_traceability(),
  );
  assert.ok(metrics['reviewer_obligations_added'] >= 1);
  assert.ok(
    metrics['reviewer_obligations_unaddressed'] >=
      sample['coverage_expectations']['reviewer_obligations_unaddressed_min'],
  );
});

// ---- ConformanceCoverageInvariantTest --------------------------------------

/**
 * 与 Python `_run_with_ledger` 等价：在完整产物上注入开放歧义和给定台账，
 * 用 conformance/run_conformance.ts 子进程检查，返回退出码与报告。
 */
async function run_with_ledger(
  t: { after: (fn: () => void | Promise<void>) => void },
  ledger: Record<string, any>,
): Promise<{ status: number; report: any }> {
  const artifacts = full_artifacts();
  const requirements = artifacts['requirement_ir']['requirements'] as Array<
    Record<string, any>
  >;
  requirements[1]['ambiguities'] = [
    {
      id: 'AMB-1',
      description: 'VIP limit is undefined',
      severity: 'high',
      status: 'open',
    },
  ];
  artifacts['requirement_quality_report']['blocking_items'] = [
    'VIP limit is undefined',
  ];
  artifacts['coverage_obligation_ir'] = ledger;

  const tmp = await tempDir(t);
  const runDir = join(tmp.path, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  for (const [artifactType, data] of Object.entries(artifacts)) {
    const filename =
      FILES[artifactType] ?? `${artifactType.replace(/_/g, '-')}.json`;
    writeFileSync(
      join(runDir, 'artifacts', filename),
      JSON.stringify(data),
      'utf8',
    );
  }
  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    runDir,
  ]);
  return { status: result.status, report: JSON.parse(result.stdout) };
}

test('conformance flags trap ledger', async (t) => {
  const trapLedger = JSON.parse(
    readFileSync(
      join(
        TRAPS,
        'TRAP-STATE-001',
        'artifacts',
        'coverage-obligation-ir.json',
      ),
      'utf8',
    ),
  );
  const { status, report } = await run_with_ledger(t, trapLedger);
  assert.notEqual(status, 0, JSON.stringify(report['problems']));
  assert.equal(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('coverage:'),
    ),
    true,
    JSON.stringify(report['problems']),
  );
});

test('conformance flags missing summary bucket', async (t) => {
  const trapLedger = JSON.parse(
    readFileSync(
      join(
        TRAPS,
        'TRAP-STATE-001',
        'artifacts',
        'coverage-obligation-ir.json',
      ),
      'utf8',
    ),
  );
  delete trapLedger['summary']['by_family']['state'];
  const { status, report } = await run_with_ledger(t, trapLedger);
  assert.notEqual(status, 0, JSON.stringify(report['problems']));
  assert.equal(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('missing summary.by_family.state'),
    ),
    true,
    JSON.stringify(report['problems']),
  );
});

// ---- helpers ---------------------------------------------------------------

function readdirDirectories(path: string): string[] {
  // 只取目录本身（Python 的 `TRAPS.glob("*/")` 语义）。
  return readdirSync(path)
    .filter((name) => statSync(join(path, name)).isDirectory())
    .sort()
    .map((name) => join(path, name));
}

function fileExists(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}
