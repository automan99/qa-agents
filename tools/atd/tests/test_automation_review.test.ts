import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { checkAutomationReviewGate } from '../automation_review.js';
import { canonicalJson, sha256File, sha256Text } from '../common.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

const REVIEW_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'review',
);
const SCHEMAS = repoPath('schemas');

const PLAN_HASH = 'sha256:' + '1'.repeat(64);
const MANIFEST_HASH = 'sha256:' + '2'.repeat(64);
const EXECUTION_HASH = 'sha256:' + '3'.repeat(64);
const OTHER_HASH = 'sha256:' + 'a'.repeat(64);

interface CaseSpec {
  case_id: string;
  priority: string;
}

interface PlanItemSpec {
  case_id: string;
  code_artifact: string;
}

interface CodeFileSpec {
  fixture: string;
  dest: string;
}

interface ResultSpec {
  case_id: string;
  status: string;
}

interface MakeRunOptions {
  cases?: CaseSpec[];
  planItems?: PlanItemSpec[];
  codeFiles?: CodeFileSpec[];
  results?: ResultSpec[];
  /** `null` 省略报告；对象为对默认通过报告的覆盖。 */
  report?: Record<string, unknown> | null;
  flake?: Record<string, unknown> | null;
  coverage?: Record<string, unknown> | null;
}

function expectedInputHash(): string {
  return sha256Text(
    canonicalJson({
      code_manifest_hash: MANIFEST_HASH,
      execution_report_hash: EXECUTION_HASH,
      plan_hash: PLAN_HASH,
    }),
  );
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function envelope(
  artifactType: string,
  contentHash = OTHER_HASH,
): Record<string, unknown> {
  return {
    artifact_id: `${artifactType.toUpperCase()}-1`,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-REVIEW',
    task_id: 'T-REVIEW',
    source_refs: [{ artifact_type: 'test_case_ir', path: 'artifacts/test-case-ir.json' }],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
  };
}

function validReport(targetArtifacts: string[]): Record<string, unknown> {
  return {
    ...envelope('automation_review_report'),
    artifact_id: 'ARR-1',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: expectedInputHash(),
    findings: [],
    target_artifacts: targetArtifacts,
    checked_at: '2026-12-05T10:00:00Z',
  };
}

async function makeRun(
  t: TestContext,
  options: MakeRunOptions = {},
): Promise<{ runDir: string; codeRoot: string }> {
  const dir = await tempDir(t);
  const runDir = dir.path;
  const artifactsDir = join(runDir, 'artifacts');
  const codeRoot = join(runDir, 'workspace', 'code');

  const cases: CaseSpec[] = options.cases ?? [{ case_id: 'TC-1', priority: 'P1' }];
  const planItems: PlanItemSpec[] =
    options.planItems ??
    cases.map((entry) => ({
      case_id: entry.case_id,
      code_artifact: `tests/review/${entry.case_id}.py`,
    }));
  const codeFiles: CodeFileSpec[] =
    options.codeFiles ??
    planItems.map((entry) => ({
      fixture: join('code', 'test_tc_pass.py'),
      dest: entry.code_artifact,
    }));

  const artifactEntries: Array<Record<string, unknown>> = [];
  for (const file of codeFiles) {
    const destination = join(codeRoot, file.dest);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(REVIEW_FIXTURES, file.fixture), destination);
    const planItem = planItems.find((entry) => entry.code_artifact === file.dest);
    artifactEntries.push({
      path: file.dest,
      language: 'python',
      framework: 'pytest',
      content_hash: sha256File(destination),
      generated_by: { agent_id: 'test', run_id: null },
      source_case_ids: planItem ? [planItem.case_id] : [],
      keyword_ids: [],
      dependencies: [],
      status: 'generated',
    });
  }

  await writeJson(join(artifactsDir, 'test-case-ir.json'), {
    ...envelope('test_case_ir'),
    test_cases: cases.map((entry) => ({
      case_id: entry.case_id,
      title: entry.case_id,
      module: 'review',
      priority: entry.priority,
      test_type: 'functional',
      source_refs: [{ document: 'PRD-1' }],
      version: 1,
      change_status: 'NEW',
      status: 'active',
    })),
  });

  await writeJson(join(artifactsDir, 'automation-plan-ir.json'), {
    ...envelope('automation_plan_ir', PLAN_HASH),
    code_root: 'workspace/code',
    target_root: null,
    items: planItems.map((entry) => ({
      case_id: entry.case_id,
      code_artifact: entry.code_artifact,
      target_path: entry.code_artifact,
      language: 'python',
      framework: 'pytest',
      env_type: 'default',
      testbed: null,
      scenes: ['common'],
      keyword_ids: [],
      shard_id: 'shard-001',
      automation_disposition: 'auto',
      depends_on: [],
    })),
    shards: [
      {
        shard_id: 'shard-001',
        module: 'review',
        env_type: 'default',
        case_ids: planItems.map((entry) => entry.case_id),
      },
    ],
  });

  await writeJson(join(artifactsDir, 'code-manifest.json'), {
    ...envelope('code_manifest', MANIFEST_HASH),
    code_root: 'workspace/code',
    artifacts: artifactEntries,
  });

  const results: ResultSpec[] =
    options.results ?? cases.map((entry) => ({ case_id: entry.case_id, status: 'passed' }));
  await writeJson(join(artifactsDir, 'execution-report-ir.json'), {
    ...envelope('execution_report_ir', EXECUTION_HASH),
    runs: [
      {
        run_id: 'RUN-1',
        adapter: 'mock-pytest',
        adapter_version: '1',
        engine: 'pytest',
        engine_version: null,
        env_fingerprint: null,
        code_manifest_hash: MANIFEST_HASH,
        started_at: '2026-12-05T10:00:00Z',
        finished_at: '2026-12-05T10:01:00Z',
        results: results.map((entry) => {
          const item = planItems.find((candidate) => candidate.case_id === entry.case_id);
          return {
            case_id: entry.case_id,
            code_artifact: item?.code_artifact ?? '',
            status: entry.status,
            duration_ms: 1,
            failure_category: entry.status === 'failed' ? 'case_defect' : null,
            skip_reason: null,
            message: null,
            evidence: [],
            retry_of: null,
          };
        }),
        artifacts: [],
        metadata: {},
      },
    ],
  });

  if (options.report !== null) {
    const report = {
      ...validReport(planItems.map((entry) => entry.code_artifact)),
      ...(options.report ?? {}),
    };
    await writeJson(join(artifactsDir, 'automation-review-report.json'), report);
  }

  if (options.flake) {
    await writeJson(join(artifactsDir, 'flake-report-ir.json'), {
      ...envelope('flake_report_ir'),
      ...options.flake,
    });
  }

  if (options.coverage) {
    await writeJson(join(artifactsDir, 'automation-coverage-ir.json'), {
      ...envelope('automation_coverage_ir'),
      ...options.coverage,
    });
  }

  return { runDir, codeRoot };
}

function blockersMatching(blockers: string[], needle: string): string[] {
  return blockers.filter((item) => item.includes(needle));
}

test('valid report with all-pass execution and no stubs passes E-G4', async (t) => {
  const { runDir } = await makeRun(t);
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.gate, 'E-G4');
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blockers, []);
  assert.ok(result.warnings.includes('review_isolation_manual'));
  assert.equal(typeof result.checked_at, 'string');
});

test('missing review report fails', async (t) => {
  const { runDir } = await makeRun(t, { report: null });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('missing_automation_review_report'));
});

test('review verdict other than pass fails', async (t) => {
  const { runDir } = await makeRun(t, { report: { verdict: 'fail' } });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.equal(blockersMatching(result.blockers, 'review_verdict_not_pass').length, 1);
});

test('input manifest hash mismatch fails', async (t) => {
  const { runDir } = await makeRun(t, {
    report: { input_manifest_hash: OTHER_HASH },
  });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('review_input_hash_mismatch'));
});

test('blocker severity finding fails the gate', async (t) => {
  const { runDir } = await makeRun(t, {
    report: {
      findings: [
        {
          code: 'ASSERTION_WEAK',
          severity: 'blocker',
          message: 'only checks the HTTP status code',
          case_id: 'TC-1',
          evidence: ['tests/review/TC-1.py:4'],
        },
      ],
    },
  });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.equal(blockersMatching(result.blockers, 'review_finding_blocker').length, 1);
  assert.equal(blockersMatching(result.blockers, 'ASSERTION_WEAK').length, 1);
});

test('validateCode failure fails the gate', async (t) => {
  const { runDir } = await makeRun(t, {
    cases: [{ case_id: 'TC-CORRUPT', priority: 'P2' }],
    planItems: [
      {
        case_id: 'TC-CORRUPT',
        code_artifact: 'tests/review/test_tc_corrupt.py',
      },
    ],
    codeFiles: [{ fixture: join('code', 'test_tc_corrupt.py'), dest: 'tests/review/test_tc_corrupt.py' }],
  });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((item) => item.startsWith('code_validation:')));
  assert.equal(blockersMatching(result.blockers, 'unbalanced_brackets').length > 0, true);
});

test('P0 case without a passed execution result fails', async (t) => {
  const { runDir } = await makeRun(t, {
    cases: [{ case_id: 'TC-1', priority: 'P0' }],
    results: [{ case_id: 'TC-1', status: 'failed' }],
  });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('case_not_passed: TC-1'));
});

test('P0 case whose code contains pytest.skip fails', async (t) => {
  const { runDir } = await makeRun(t, {
    cases: [{ case_id: 'TC-SKIP', priority: 'P0' }],
    planItems: [
      { case_id: 'TC-SKIP', code_artifact: 'tests/review/test_tc_skip.py' },
    ],
    codeFiles: [{ fixture: join('code', 'test_tc_skip.py'), dest: 'tests/review/test_tc_skip.py' }],
  });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('case_has_skip: TC-SKIP'));
});

test('P0 flaky case fails while P2 flaky only warns', async (t) => {
  const high = await makeRun(t, {
    cases: [{ case_id: 'TC-1', priority: 'P0' }],
    flake: {
      cases: [{ case_id: 'TC-1', flaky: true }],
    },
  });
  const highResult = checkAutomationReviewGate(high.runDir);
  assert.equal(highResult.status, 'fail');
  assert.ok(highResult.blockers.includes('flaky_high_priority: TC-1'));

  const low = await makeRun(t, {
    cases: [{ case_id: 'TC-2', priority: 'P2' }],
    flake: {
      cases: [{ case_id: 'TC-2', flaky: true }],
    },
  });
  const lowResult = checkAutomationReviewGate(low.runDir);
  assert.equal(lowResult.status, 'pass');
  assert.ok(lowResult.warnings.includes('flaky_low_priority: TC-2'));
});

test('review report validates against the schema', async () => {
  const report = JSON.parse(
    await readFile(join(REVIEW_FIXTURES, 'report', 'valid-report.json'), 'utf8'),
  ) as Record<string, unknown>;
  const errors = validateArtifact(
    report,
    repoPath('schemas', 'automation-review-report.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
});

test('HIGH coverage obligation with verified false and no disposition fails', async (t) => {
  const { runDir } = await makeRun(t, {
    coverage: {
      obligations: [
        {
          obligation_id: 'COB-ORDER-001',
          risk_level: 'HIGH',
          verified: false,
          disposition: 'pending',
        },
      ],
      summary: { designed: 1, automated: 1, verified: 0 },
    },
  });
  const result = checkAutomationReviewGate(runDir);

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('coverage_unverified: COB-ORDER-001'));
});
