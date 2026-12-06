import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { buildAutomationCoverage } from '../automation_coverage.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'coverage',
);
const SCHEMAS = repoPath('schemas');

function hash(char: string): string {
  return 'sha256:' + char.repeat(64);
}

function envelope(artifactType: string): Dict {
  return {
    artifact_id: `${artifactType.toUpperCase()}-1`,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-COV',
    task_id: 'T-COV',
    source_refs: [{ document: 'PRD-1' }],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: hash('a'),
    status: 'draft',
    quality_status: 'pending',
  };
}

async function writeJson(path: string, value: Dict): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

interface RunOptions {
  test_cases?: Dict[];
  obligations?: Dict[];
  plan_items?: Dict[];
  manifest_entries?: Array<{ path: string; case_ids: string[]; content_hash?: string }>;
  execution_results?: Array<{
    case_id: string;
    status: string;
    failure_category?: string | null;
    retry_of?: string | null;
  }>;
  flake_cases?: Array<{ case_id: string; flaky: boolean }>;
  dispositions?: Dict[];
}

function caseEntry(caseId: string, extra: Dict = {}): Dict {
  return {
    case_id: caseId,
    title: caseId,
    module: 'orders',
    priority: 'P1',
    test_type: 'functional',
    design_method: 'equivalence',
    preconditions: ['the store is open'],
    test_data: [{ order_id: 'ORD-1' }],
    steps: ['create an order'],
    expected_results: ['HTTP 201'],
    requirement_ids: ['REQ-1'],
    test_point_ids: ['TP-1'],
    source_refs: [{ document: 'PRD-1' }],
    version: 1,
    change_status: 'NEW',
    status: 'active',
    ...extra,
  };
}

function obligation(caseId: string, riskLevel: string): Dict {
  return {
    obligation_id: caseId,
    origin: 'catalog',
    family: 'FUNCTIONAL',
    dimension_id: `DIM-${caseId}`,
    coverage_item: caseId,
    technique: 'equivalence',
    target: { module: 'orders' },
    risk_level: riskLevel,
    required_evidence: [],
    source_refs: [{ document: 'PRD-1' }],
    status: 'covered',
    covered_by: { test_point_ids: [], test_case_ids: [] },
    disposition: null,
  };
}

function coverageObligationIr(obligations: Dict[]): Dict {
  return {
    ...envelope('coverage_obligation_ir'),
    catalog_version: '1',
    generator_version: '1',
    generated_at: '2026-12-05T10:00:00Z',
    obligations,
    summary: { total: obligations.length },
    gaps: [],
    exclusions: [],
    source_artifact_hashes: {},
  };
}

function planItem(caseId: string, codeArtifact?: string): Dict {
  const path = codeArtifact ?? `tests/orders/test_${caseId.toLowerCase()}.py`;
  return {
    case_id: caseId,
    code_artifact: path,
    target_path: path,
    language: 'python',
    framework: 'pytest',
    env_type: 'default',
    testbed: null,
    scenes: ['common'],
    keyword_ids: [],
    shard_id: 'shard-001',
    automation_disposition: 'auto',
    depends_on: [],
  };
}

function planIr(items: Dict[]): Dict {
  return {
    ...envelope('automation_plan_ir'),
    code_root: 'workspace/code',
    target_root: null,
    items,
    shards: [
      {
        shard_id: 'shard-001',
        module: 'orders',
        env_type: 'default',
        case_ids: items.map((item) => item['case_id']),
      },
    ],
  };
}

function manifestIr(
  entries: Array<{ path: string; case_ids: string[]; content_hash?: string }>,
): Dict {
  return {
    ...envelope('code_manifest'),
    code_root: 'workspace/code',
    artifacts: entries.map((entry) => ({
      path: entry.path,
      language: 'python',
      framework: 'pytest',
      content_hash: entry.content_hash ?? hash('1'),
      generated_by: { agent_id: 'test', run_id: null },
      source_case_ids: entry.case_ids,
      keyword_ids: [],
      dependencies: [],
      status: 'generated',
    })),
  };
}

function executionIr(
  results: Array<{
    case_id: string;
    status: string;
    failure_category?: string | null;
    retry_of?: string | null;
  }>,
  runId = 'RUN-1',
): Dict {
  return {
    ...envelope('execution_report_ir'),
    runs: [
      {
        run_id: runId,
        adapter: 'mock-pytest',
        adapter_version: '1',
        engine: 'pytest',
        engine_version: null,
        env_fingerprint: null,
        code_manifest_hash: hash('d'),
        started_at: '2026-12-05T10:00:00Z',
        finished_at: '2026-12-05T10:01:00Z',
        results: results.map((result) => ({
          case_id: result.case_id,
          code_artifact: '',
          status: result.status,
          duration_ms: 1,
          failure_category: result.failure_category ?? null,
          skip_reason: null,
          message: null,
          evidence: [],
          retry_of: result.retry_of ?? null,
        })),
        artifacts: [],
        metadata: {},
      },
    ],
  };
}

function flakeIr(cases: Array<{ case_id: string; flaky: boolean }>): Dict {
  return {
    ...envelope('flake_report_ir'),
    cases: cases.map((entry) => ({
      case_id: entry.case_id,
      code_manifest_hash: hash('d'),
      env_fingerprint: null,
      attempts: entry.flaky ? 2 : 1,
      statuses: entry.flaky ? ['passed', 'failed'] : ['passed'],
      passed_count: 1,
      failed_count: entry.flaky ? 1 : 0,
      error_count: 0,
      skipped_count: 0,
      blocked_count: 0,
      flaky: entry.flaky,
      pass_rate: entry.flaky ? 0.5 : 1,
      last_status: 'passed',
      risk: entry.flaky ? 'high' : 'low',
    })),
    summary: {
      total: cases.length,
      flaky: cases.filter((entry) => entry.flaky).length,
      high_risk_flaky: cases.filter((entry) => entry.flaky).length,
      quarantined: cases.filter((entry) => entry.flaky).length,
    },
  };
}

function dispositionIr(dispositions: Dict[]): Dict {
  return {
    ...envelope('coverage_disposition_ir'),
    dispositions,
  };
}

/** 复制基准 fixture，再按需覆盖或删除单个产物。 */
async function makeRun(
  t: TestContext,
  overrides: Record<string, Dict | null> = {},
): Promise<string> {
  const dir = await tempDir(t);
  const artifacts = join(dir.path, 'artifacts');
  await cp(FIXTURES, artifacts, { recursive: true });
  for (const [name, value] of Object.entries(overrides)) {
    const path = join(artifacts, name);
    if (value === null) {
      await rm(path, { force: true });
    } else {
      await writeJson(path, value);
    }
  }
  return dir.path;
}

function obligationsOf(report: Dict): Dict[] {
  return report['obligations'] as Dict[];
}

function obligationById(report: Dict, obligationId: string): Dict {
  const found = obligationsOf(report).find(
    (entry) => entry['obligation_id'] === obligationId,
  );
  assert.ok(found, `missing obligation ${obligationId}`);
  return found;
}

test('designed but not planned obligation is not automated or verified', async (t) => {
  const runDir = await makeRun(t, {
    'automation-plan-ir.json': planIr([planItem('TC-1')]),
    'code-manifest.json': manifestIr([
      { path: 'tests/orders/test_tc_1.py', case_ids: ['TC-1'] },
    ]),
    'execution-report-ir.json': executionIr([
      { case_id: 'TC-1', status: 'passed' },
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-002');

  assert.equal(entry['designed'], true);
  assert.equal(entry['automated'], false);
  assert.equal(entry['verified'], false);
  assert.deepEqual(entry['case_ids'], ['TC-2']);
  assert.deepEqual(entry['code_artifacts'], []);
  assert.deepEqual(entry['execution_evidence'], []);
  assert.equal(entry['disposition'], 'pending');
});

test('assurance scope refuses to count mock evidence as verified', async (t) => {
  const runDir = await makeRun(t);
  await writeJson(join(runDir, 'run.json'), { assurance_scope: 'assurance' });

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(entry['automated'], true);
  assert.equal(entry['verified'], false);
  assert.deepEqual(entry['execution_evidence'], []);
  assert.equal(entry['disposition'], 'pending');
  assert.equal(report['assurance_open'], false);
});

test('contract scope forces verified=false and assurance_open=true', async (t) => {
  const runDir = await makeRun(t);
  await writeJson(join(runDir, 'run.json'), { assurance_scope: 'contract' });

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(entry['automated'], true);
  assert.equal(entry['verified'], false);
  assert.equal(entry['disposition'], 'pending');
  assert.equal(report['assurance_open'], true);
  const summary = report['summary'] as Dict;
  assert.equal(summary['verified'], 0);
  for (const bucket of Object.values(
    summary['by_risk'] as Record<string, Dict>,
  )) {
    assert.equal(bucket['verified'], 0);
  }
});

test('planned and manifested obligation is automated without execution evidence', async (t) => {
  const runDir = await makeRun(t, { 'execution-report-ir.json': null });

  const { report, reportPath } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(reportPath, join(runDir, 'artifacts', 'automation-coverage-ir.json'));
  assert.ok(existsSync(reportPath));
  assert.equal(entry['automated'], true);
  assert.equal(entry['verified'], false);
  assert.deepEqual(entry['code_artifacts'], ['tests/orders/test_tc_1.py']);
  assert.deepEqual(entry['execution_evidence'], []);
  assert.equal(entry['disposition'], 'pending');
});

test('passed execution verifies an automated obligation', async (t) => {
  const runDir = await makeRun(t);

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(entry['automated'], true);
  assert.equal(entry['verified'], true);
  assert.deepEqual(entry['execution_evidence'], ['RUN-1/TC-1']);
  assert.equal(entry['disposition'], 'covered');
});

test('failed execution does not verify an automated obligation', async (t) => {
  const runDir = await makeRun(t, {
    'execution-report-ir.json': executionIr([
      { case_id: 'TC-1', status: 'failed', failure_category: 'case_defect' },
      { case_id: 'TC-2', status: 'passed' },
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const failed = obligationById(report, 'COB-FUNCTIONAL-001');
  const passed = obligationById(report, 'COB-FUNCTIONAL-002');

  assert.equal(failed['automated'], true);
  assert.equal(failed['verified'], false);
  assert.deepEqual(failed['execution_evidence'], []);
  assert.equal(failed['disposition'], 'pending');
  assert.equal(passed['verified'], true);
});

test('flaky case blocks verification even when it passed', async (t) => {
  const runDir = await makeRun(t, {
    'flake-report-ir.json': flakeIr([{ case_id: 'TC-1', flaky: true }]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(entry['automated'], true);
  assert.equal(entry['verified'], false);
  assert.deepEqual(entry['execution_evidence'], ['RUN-1/TC-1']);
  assert.equal(entry['disposition'], 'pending');
});

test('environment failure verifies only after a marked retry passes', async (t) => {
  const runDir = await makeRun(t, {
    'execution-report-ir.json': executionIr([
      {
        case_id: 'TC-1',
        status: 'failed',
        failure_category: 'environment',
      },
      { case_id: 'TC-1', status: 'passed', retry_of: 'TC-1-attempt-1' },
      { case_id: 'TC-2', status: 'passed' },
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(entry['verified'], true);
  assert.deepEqual(entry['execution_evidence'], ['RUN-1/TC-1']);
});

test('environment failure without retry data is not verified', async (t) => {
  const runDir = await makeRun(t, {
    'execution-report-ir.json': executionIr([
      {
        case_id: 'TC-1',
        status: 'failed',
        failure_category: 'environment',
      },
      { case_id: 'TC-2', status: 'passed' },
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(entry['automated'], true);
  assert.equal(entry['verified'], false);
  assert.equal(entry['disposition'], 'pending');
});

test('missing execution report leaves obligations unverified without crashing', async (t) => {
  const runDir = await makeRun(t, { 'execution-report-ir.json': null });

  const { report } = buildAutomationCoverage({ runDir });
  const entries = obligationsOf(report);

  assert.equal(entries.length, 2);
  assert.equal(entries.every((entry) => entry['verified'] === false), true);
  assert.equal(entries.every((entry) => entry['automated'] === true), true);
});

test('uses coverage-obligation-ir obligations and risk levels when present', async (t) => {
  const runDir = await makeRun(t);

  const { report } = buildAutomationCoverage({ runDir });
  const entries = obligationsOf(report);

  assert.deepEqual(
    entries.map((entry) => entry['obligation_id']),
    ['COB-FUNCTIONAL-001', 'COB-FUNCTIONAL-002'],
  );
  assert.deepEqual(
    entries.map((entry) => entry['risk_level']),
    ['HIGH', 'MEDIUM'],
  );
  assert.equal(entries.every((entry) => entry['designed'] === true), true);
});

test('synthesizes CASE obligations and maps priority to risk when ledger absent', async (t) => {
  const runDir = await makeRun(t, {
    'coverage-obligation-ir.json': null,
    'test-case-ir.json': {
      ...envelope('test_case_ir'),
      test_cases: [
        caseEntry('TC-1', { priority: 'P0' }),
        caseEntry('TC-2', { priority: 'P1', risk_level: 'LOW' }),
      ],
    },
  });

  const { report } = buildAutomationCoverage({ runDir });
  const entries = obligationsOf(report);

  assert.deepEqual(
    entries.map((entry) => entry['obligation_id']),
    ['CASE-TC-1', 'CASE-TC-2'],
  );
  assert.deepEqual(
    entries.map((entry) => entry['risk_level']),
    ['CRITICAL', 'LOW'],
  );
  assert.equal(entries.every((entry) => entry['designed'] === true), true);
  assert.equal(entries.every((entry) => entry['automated'] === true), true);
  assert.equal(entries.every((entry) => entry['verified'] === true), true);
});

test('preserves not_applicable and waived dispositions', async (t) => {
  const runDir = await makeRun(t, {
    'coverage-disposition-ir.json': dispositionIr([
      {
        obligation_id: 'COB-FUNCTIONAL-001',
        requested_disposition: 'not_applicable',
        rationale: 'covered by a platform contract test',
      },
      {
        obligation_id: 'COB-FUNCTIONAL-002',
        disposition: 'waived',
        requested_disposition: 'pending',
        rationale: 'residual risk accepted by the owner',
      },
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });

  assert.equal(
    obligationById(report, 'COB-FUNCTIONAL-001')['disposition'],
    'not_applicable',
  );
  assert.equal(
    obligationById(report, 'COB-FUNCTIONAL-002')['disposition'],
    'waived',
  );
});

test('planned obligation with an empty manifest content_hash is not automated', async (t) => {
  const runDir = await makeRun(t, {
    'code-manifest.json': manifestIr([
      {
        path: 'tests/orders/test_tc_1.py',
        case_ids: ['TC-1'],
        content_hash: '',
      },
      { path: 'tests/orders/test_tc_2.py', case_ids: ['TC-2'] },
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const entry = obligationById(report, 'COB-FUNCTIONAL-001');

  assert.equal(entry['designed'], true);
  assert.equal(entry['automated'], false);
  assert.equal(entry['verified'], false);
  assert.deepEqual(entry['code_artifacts'], []);
  assert.equal(entry['disposition'], 'pending');
});

test('unreferenced ledger obligation stays in the denominator as not designed', async (t) => {
  const runDir = await makeRun(t, {
    'coverage-obligation-ir.json': coverageObligationIr([
      obligation('COB-FUNCTIONAL-001', 'HIGH'),
      obligation('COB-FUNCTIONAL-002', 'MEDIUM'),
      obligation('COB-FUNCTIONAL-003', 'LOW'),
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const entries = obligationsOf(report);
  const unreferenced = obligationById(report, 'COB-FUNCTIONAL-003');

  assert.equal(entries.length, 3);
  assert.equal(unreferenced['designed'], false);
  assert.equal(unreferenced['automated'], false);
  assert.equal(unreferenced['verified'], false);
  assert.deepEqual(unreferenced['case_ids'], []);
  assert.equal(unreferenced['disposition'], 'pending');
  assert.equal((report['summary'] as Dict)['designed'], 0.6667);
});

test('summary percentages and by_risk counts are correct', async (t) => {
  const caseIds = ['TC-1', 'TC-2', 'TC-3', 'TC-4'];
  const obligationIds = [
    'COB-CRITICAL-1',
    'COB-HIGH-1',
    'COB-MEDIUM-1',
    'COB-LOW-1',
  ];
  const risks = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
  const testCases = caseIds.map((caseId, index) =>
    caseEntry(caseId, {
      coverage_obligation_ids: [obligationIds[index]],
    }),
  );
  const ledger = coverageObligationIr(
    obligationIds.map((obligationId, index) => obligation(obligationId, risks[index])),
  );
  const items = caseIds
    .slice(0, 3)
    .map((caseId) => planItem(caseId));
  const manifest = manifestIr(
    caseIds.slice(0, 3).map((caseId, index) => ({
      path: `tests/orders/test_${caseId.toLowerCase()}.py`,
      case_ids: [caseId],
      content_hash: hash(String(index + 1)),
    })),
  );

  const runDir = await makeRun(t, {
    'test-case-ir.json': { ...envelope('test_case_ir'), test_cases: testCases },
    'coverage-obligation-ir.json': ledger,
    'automation-plan-ir.json': planIr(items),
    'code-manifest.json': manifest,
    'execution-report-ir.json': executionIr([
      { case_id: 'TC-1', status: 'passed' },
      { case_id: 'TC-2', status: 'passed' },
      { case_id: 'TC-3', status: 'failed', failure_category: 'case_defect' },
    ]),
  });

  const { report } = buildAutomationCoverage({ runDir });
  const summary = report['summary'] as Dict;

  assert.equal(summary['total'], 4);
  assert.equal(summary['designed'], 1.0);
  assert.equal(summary['automated'], 0.75);
  assert.equal(summary['verified'], 0.5);
  assert.deepEqual(summary['by_risk'], {
    CRITICAL: { total: 1, verified: 1 },
    HIGH: { total: 1, verified: 1 },
    MEDIUM: { total: 1, verified: 0 },
    LOW: { total: 1, verified: 0 },
  });

  const low = obligationById(report, 'COB-LOW-1');
  assert.equal(low['designed'], true);
  assert.equal(low['automated'], false);
  assert.equal(low['verified'], false);
});

test('report validates against automation-coverage-ir schema', async (t) => {
  const runDir = await makeRun(t);

  const { report } = buildAutomationCoverage({ runDir });
  const errors = validateArtifact(
    report,
    repoPath('schemas', 'automation-coverage-ir.schema.json'),
    SCHEMAS,
  );

  assert.deepEqual(errors, []);
});

test('same inputs produce the same report and content_hash', async (t) => {
  const runDir = await makeRun(t);

  const first = buildAutomationCoverage({ runDir }).report;
  const second = buildAutomationCoverage({ runDir }).report;

  assert.equal(first['content_hash'], second['content_hash']);
  assert.equal(first['artifact_id'], second['artifact_id']);

  const withoutCreatedAt = (report: Dict): Dict => {
    const copy = { ...report };
    delete copy['created_at'];
    return copy;
  };
  assert.deepEqual(withoutCreatedAt(first), withoutCreatedAt(second));
});

test('missing required input raises ValueError', async (t) => {
  const runDir = await makeRun(t, { 'automation-design-ir.json': null });

  assert.throws(
    () => buildAutomationCoverage({ runDir }),
    (error: unknown) =>
      error instanceof Error && error.name === 'ValueError',
  );
});
