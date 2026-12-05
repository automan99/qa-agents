import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import {
  checkAutomationChangeGate,
  type AutomationChangeGate,
} from '../automation_change_gates.js';
import { canonicalJson, sha256File, sha256Text } from '../common.js';
import { repoPath } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'change-gates',
);
const CODE_FIXTURES = join(FIXTURES, 'code');

const PLAN_HASH = 'sha256:' + '1'.repeat(64);
const MANIFEST_HASH = 'sha256:' + '2'.repeat(64);
const EXECUTION_HASH = 'sha256:' + '3'.repeat(64);
const TEST_CASE_HASH = 'sha256:' + '4'.repeat(64);
const CHANGE_SET_HASH = 'sha256:' + '5'.repeat(64);
const INCREMENTAL_HASH = 'sha256:' + '6'.repeat(64);
const REVIEW_HASH = 'sha256:' + '7'.repeat(64);
const OTHER_HASH = 'sha256:' + 'a'.repeat(64);

type Dict = Record<string, unknown>;

interface CaseSpec {
  case_id: string;
  priority?: string;
  risk_level?: string;
}

interface ResultSpec {
  case_id: string;
  status: string;
  failure_category?: string | null;
  skip_reason?: string | null;
}

interface MakeRunOptions {
  cases?: CaseSpec[];
  /** case_id -> fixture filename under `code/`; default `test_tc_pass.py`. */
  codeByCase?: Record<string, string>;
  /** 顶层产物覆盖；`null` 表示不写该产物。 */
  changeSet?: Dict | null;
  incrementalPlan?: Dict | null;
  plan?: Dict | null;
  manifest?: Dict | null;
  executionReport?: Dict | null;
  reviewReport?: Dict | null;
  executionResults?: ResultSpec[];
  flake?: Dict | null;
  coverage?: Dict | null;
}

interface RunEnv {
  runDir: string;
  codeRoot: string;
  artifactsDir: string;
  caseA: string;
  caseB: string;
  pathA: string;
  pathB: string;
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (
    typeof base !== 'object' ||
    base === null ||
    Array.isArray(base) ||
    typeof patch !== 'object' ||
    patch === null ||
    Array.isArray(patch)
  ) {
    return patch;
  }
  const out: Dict = { ...(base as Dict) };
  for (const [key, value] of Object.entries(patch as Dict)) {
    out[key] = key in out ? deepMerge(out[key], value) : value;
  }
  return out;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function editJson(
  path: string,
  edit: (data: Dict) => void,
): Promise<void> {
  const data = JSON.parse(await readFile(path, 'utf8')) as Dict;
  edit(data);
  await writeJson(path, data);
}

function envelope(artifactType: string, contentHash: string): Dict {
  return {
    artifact_id: `${artifactType.toUpperCase()}-1`,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-CHANGE-GATES',
    task_id: 'T-CHANGE-GATES',
    source_refs: [{ artifact_type: 'test_case_ir', path: 'artifacts/test-case-ir.json' }],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
  };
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

function codePath(caseId: string): string {
  const slug = caseId.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return `tests/cg/test_${slug}.py`;
}

async function writeMerged(
  path: string,
  base: Dict,
  patch: Dict | null | undefined,
): Promise<void> {
  if (patch === null) return;
  const value = patch === undefined ? base : (deepMerge(base, patch) as Dict);
  await writeJson(path, value);
}

async function makeRun(t: TestContext, options: MakeRunOptions = {}): Promise<RunEnv> {
  const runDir = await mkdtemp(join(tmpdir(), 'atd-cg-'));
  t.after(async () => {
    await rm(runDir, { recursive: true, force: true });
  });

  const artifactsDir = join(runDir, 'artifacts');
  const codeRoot = join(runDir, 'workspace', 'code');

  const cases: CaseSpec[] =
    options.cases ?? [
      { case_id: 'TC-CG-A', priority: 'P1' },
      { case_id: 'TC-CG-B', priority: 'P2' },
    ];
  const caseA = cases[0].case_id;
  const caseB = cases[1].case_id;
  const pathA = codePath(caseA);
  const pathB = codePath(caseB);

  /* 代码与清单 ------------------------------------------------------ */
  const hashByPath = new Map<string, string>();
  for (const spec of cases) {
    const relative = codePath(spec.case_id);
    const destination = join(codeRoot, relative);
    await mkdir(dirname(destination), { recursive: true });
    const fixture = options.codeByCase?.[spec.case_id] ?? 'test_tc_pass.py';
    await cp(join(CODE_FIXTURES, fixture), destination);
    hashByPath.set(relative, sha256File(destination));
  }

  const manifestArtifacts = cases.map((spec) => {
    const relative = codePath(spec.case_id);
    return {
      path: relative,
      language: 'python',
      framework: 'pytest',
      content_hash: hashByPath.get(relative),
      generated_by: { agent_id: 'test', run_id: null },
      source_case_ids: [spec.case_id],
      keyword_ids: [],
      dependencies: [],
      status: 'generated',
    };
  });

  /* 产物 ------------------------------------------------------------ */
  const changeSet: Dict = {
    ...envelope('automation_change_set', CHANGE_SET_HASH),
    artifact_id: 'ACS-CG-1',
    cases: {
      added: [],
      removed: [],
      changed: [caseA],
      unchanged: [caseB],
    },
    code: {
      affected: [pathA],
      removed: [],
      unaffected: [
        {
          path: pathB,
          content_hash: hashByPath.get(pathB),
          baseline_content_hash: hashByPath.get(pathB),
        },
      ],
    },
    warnings: [],
    summary: {
      added: 0,
      removed: 0,
      changed: 1,
      unchanged: 1,
      affected_code: 1,
      removed_code: 0,
      unaffected_code: 1,
    },
  };

  const plan: Dict = {
    ...envelope('automation_plan_ir', PLAN_HASH),
    code_root: 'workspace/code',
    target_root: null,
    items: cases.map((spec) => ({
      case_id: spec.case_id,
      code_artifact: codePath(spec.case_id),
      target_path: codePath(spec.case_id),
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
        module: 'cg',
        env_type: 'default',
        case_ids: cases.map((spec) => spec.case_id),
      },
    ],
  };

  const incrementalPlan: Dict = {
    ...envelope('automation_plan_incremental_ir', INCREMENTAL_HASH),
    artifact_id: 'APIIR-CG-1',
    baseline_dir: '/tmp/baseline',
    change_set: 'artifacts/automation-change-set.json',
    code_root: 'workspace/code',
    affected_case_ids: [caseA],
    items: [
      {
        case_id: caseA,
        code_artifact: pathA,
        target_path: pathA,
        language: 'python',
        framework: 'pytest',
        env_type: 'default',
        testbed: null,
        scenes: ['common'],
        keyword_ids: [],
        shard_id: 'shard-001',
        automation_disposition: 'auto',
        depends_on: [],
      },
    ],
    preserved: [
      {
        case_id: caseB,
        code_artifact: pathB,
        content_hash: hashByPath.get(pathB),
      },
    ],
    removed_code: [],
    shards: [
      {
        shard_id: 'shard-001',
        module: 'cg',
        env_type: 'default',
        case_ids: [caseA],
      },
    ],
    summary: {
      affected_cases: 1,
      preserved_cases: 1,
      removed_code: 0,
      affected_code: 1,
    },
  };

  const manifest: Dict = {
    ...envelope('code_manifest', MANIFEST_HASH),
    code_root: 'workspace/code',
    artifacts: manifestArtifacts,
  };

  const resultSpecs: ResultSpec[] =
    options.executionResults ??
    cases.map((spec) => ({ case_id: spec.case_id, status: 'passed' }));
  const pathFor = (caseId: string): string =>
    cases.some((spec) => spec.case_id === caseId) ? codePath(caseId) : '';

  const executionReport: Dict = {
    ...envelope('execution_report_ir', EXECUTION_HASH),
    runs: [
      {
        run_id: 'RUN-CG-1',
        adapter: 'pytest-local',
        adapter_version: '1',
        engine: 'pytest',
        engine_version: null,
        env_fingerprint: 'env-cg',
        code_manifest_hash: MANIFEST_HASH,
        started_at: '2026-12-05T10:00:00Z',
        finished_at: '2026-12-05T10:01:00Z',
        results: resultSpecs.map((spec) => ({
          case_id: spec.case_id,
          code_artifact: pathFor(spec.case_id),
          status: spec.status,
          duration_ms: 1,
          failure_category: spec.failure_category ?? null,
          skip_reason: spec.skip_reason ?? null,
          message: null,
          evidence: [],
          retry_of: null,
        })),
        artifacts: [],
        metadata: {},
      },
    ],
  };

  const reviewReport: Dict = {
    ...envelope('automation_review_report', REVIEW_HASH),
    artifact_id: 'ARR-CG-1',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: expectedInputHash(),
    findings: [],
    target_artifacts: [pathA],
    checked_at: '2026-12-05T10:02:00Z',
  };

  await writeMerged(join(artifactsDir, 'test-case-ir.json'), {
    ...envelope('test_case_ir', TEST_CASE_HASH),
    test_cases: cases.map((spec) => ({
      case_id: spec.case_id,
      title: spec.case_id,
      module: 'cg',
      priority: spec.priority ?? 'P2',
      risk_level: spec.risk_level,
      test_type: 'functional',
      version: 1,
      change_status: 'NEW',
      status: 'active',
    })),
  }, undefined);
  await writeMerged(
    join(artifactsDir, 'automation-change-set.json'),
    changeSet,
    options.changeSet,
  );
  await writeMerged(
    join(artifactsDir, 'automation-plan-ir.json'),
    plan,
    options.plan,
  );
  await writeMerged(
    join(artifactsDir, 'automation-plan-incremental-ir.json'),
    incrementalPlan,
    options.incrementalPlan,
  );
  await writeMerged(
    join(artifactsDir, 'code-manifest.json'),
    manifest,
    options.manifest,
  );
  await writeMerged(
    join(artifactsDir, 'execution-report-ir.json'),
    executionReport,
    options.executionReport,
  );
  await writeMerged(
    join(artifactsDir, 'automation-review-report.json'),
    reviewReport,
    options.reviewReport,
  );

  if (options.flake != null) {
    await writeJson(join(artifactsDir, 'flake-report-ir.json'), {
      ...envelope('flake_report_ir', OTHER_HASH),
      ...options.flake,
    });
  }
  if (options.coverage != null) {
    await writeJson(join(artifactsDir, 'automation-coverage-ir.json'), {
      ...envelope('automation_coverage_ir', OTHER_HASH),
      ...options.coverage,
    });
  }

  return {
    runDir,
    codeRoot,
    artifactsDir,
    caseA,
    caseB,
    pathA,
    pathB,
  };
}

function blockersMatching(blockers: string[], needle: string): string[] {
  return blockers.filter((item) => item.includes(needle));
}

function omitCheckedAt<T extends { checked_at: string }>(value: T): Omit<T, 'checked_at'> {
  const { checked_at: _checked, ...rest } = value;
  return rest;
}

/* ------------------------------------------------------------------ */
/* E-C-G1                                                              */
/* ------------------------------------------------------------------ */

test('E-C-G1 passes a complete change set', async (t) => {
  const { runDir } = await makeRun(t);
  const result = checkAutomationChangeGate(runDir, 'E-C-G1');

  assert.equal(result.gate, 'E-C-G1');
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blockers, []);
});

test('E-C-G1 fails when the change set is missing', async (t) => {
  const { runDir } = await makeRun(t, { changeSet: null });
  const result = checkAutomationChangeGate(runDir, 'E-C-G1');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('missing_change_set'));
});

test('E-C-G1 fails on missing_code for a changed high-risk case', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    changeSet: { warnings: ['missing_code: TC-CG-A'] },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G1');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`missing_code: ${caseA}`));
});

test('E-C-G1 warns instead of blocking on low-risk missing_code', async (t) => {
  const { runDir, caseB } = await makeRun(t);
  await editJson(join(runDir, 'artifacts', 'automation-change-set.json'), (data) => {
    const cases = data['cases'] as Dict;
    cases['changed'] = ['TC-CG-A', caseB];
    cases['unchanged'] = [];
    data['warnings'] = [`missing_code: ${caseB}`];
  });
  // 低风险 B 设为 manual，免于增量计划项要求，只验证告警口径。
  await editJson(join(runDir, 'artifacts', 'automation-plan-ir.json'), (plan) => {
    const items = plan['items'] as Dict[];
    for (const item of items) {
      if (item['case_id'] === caseB) item['automation_disposition'] = 'manual';
    }
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G1');

  assert.equal(result.status, 'pass');
  assert.ok(result.warnings.includes(`missing_code: ${caseB}`));
  assert.ok(!result.blockers.includes(`missing_code: ${caseB}`));
});

test('E-C-G1 fails when an affected auto case is absent from the incremental plan', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    incrementalPlan: { items: [], affected_case_ids: ['TC-CG-A'] },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G1');

  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes(
      `affected_case_missing_from_incremental_plan: ${caseA}`,
    ),
  );
});

test('E-C-G1 exempts manual cases from the incremental plan requirement', async (t) => {
  const { runDir, caseA } = await makeRun(t);
  await editJson(join(runDir, 'artifacts', 'automation-plan-ir.json'), (plan) => {
    const items = plan['items'] as Dict[];
    for (const item of items) {
      if (item['case_id'] === caseA) item['automation_disposition'] = 'manual';
    }
  });
  await editJson(
    join(runDir, 'artifacts', 'automation-plan-incremental-ir.json'),
    (plan) => {
      plan['items'] = [];
      plan['affected_case_ids'] = [caseA];
    },
  );
  const result = checkAutomationChangeGate(runDir, 'E-C-G1');

  assert.equal(result.status, 'pass');
});

test('E-C-G1 fails when change set cases/code shapes are invalid', async (t) => {
  const { runDir } = await makeRun(t);
  await editJson(join(runDir, 'artifacts', 'automation-change-set.json'), (data) => {
    delete data['cases'];
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G1');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('invalid_change_set_shape'));
});

/* ------------------------------------------------------------------ */
/* E-C-G2                                                              */
/* ------------------------------------------------------------------ */

test('E-C-G2 passes a valid incremental manifest', async (t) => {
  const { runDir } = await makeRun(t);
  const result = checkAutomationChangeGate(runDir, 'E-C-G2');

  assert.equal(result.gate, 'E-C-G2');
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blockers, []);
});

test('E-C-G2 fails on a preserved hash mismatch', async (t) => {
  const { runDir, pathB } = await makeRun(t);
  await editJson(join(runDir, 'artifacts', 'code-manifest.json'), (manifest) => {
    const artifacts = manifest['artifacts'] as Dict[];
    const entry = artifacts.find((item) => item['path'] === pathB);
    assert.ok(entry);
    entry['content_hash'] = OTHER_HASH;
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G2');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`preserved_hash_mismatch: ${pathB}`));
});

test('E-C-G2 fails when removed code is still in the manifest', async (t) => {
  const { runDir, pathB } = await makeRun(t);
  await editJson(
    join(runDir, 'artifacts', 'automation-plan-incremental-ir.json'),
    (plan) => {
      plan['removed_code'] = [pathB];
    },
  );
  const result = checkAutomationChangeGate(runDir, 'E-C-G2');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`removed_code_still_present: ${pathB}`));
});

test('E-C-G2 fails when an affected item has no manifest entry', async (t) => {
  const { runDir, pathA } = await makeRun(t);
  await editJson(join(runDir, 'artifacts', 'code-manifest.json'), (manifest) => {
    manifest['artifacts'] = (manifest['artifacts'] as Dict[]).filter(
      (item) => item['path'] !== pathA,
    );
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G2');

  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes(`affected_item_missing_from_manifest: ${pathA}`),
  );
});

test('E-C-G2 fails when validateCode rejects the incremental code', async (t) => {
  const { runDir } = await makeRun(t, {
    codeByCase: { 'TC-CG-A': 'test_tc_corrupt.py' },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G2');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((item) => item.startsWith('code_validation:')));
  assert.ok(
    blockersMatching(result.blockers, 'unbalanced_brackets').length > 0,
  );
});

test('E-C-G2 warns on code_changed_without_case_change', async (t) => {
  const { runDir, pathB } = await makeRun(t);
  await editJson(join(runDir, 'artifacts', 'automation-change-set.json'), (data) => {
    data['warnings'] = [`code_changed_without_case_change: ${pathB}`];
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G2');

  assert.equal(result.status, 'pass');
  assert.ok(
    result.warnings.includes(`code_changed_without_case_change: ${pathB}`),
  );
});

/* ------------------------------------------------------------------ */
/* E-C-G3                                                              */
/* ------------------------------------------------------------------ */

test('E-C-G3 passes when every affected result passed', async (t) => {
  const { runDir } = await makeRun(t);
  const result = checkAutomationChangeGate(runDir, 'E-C-G3');

  assert.equal(result.gate, 'E-C-G3');
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blockers, []);
});

test('E-C-G3 blocks an affected case without a result', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    executionResults: [{ case_id: 'TC-CG-B', status: 'passed' }],
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G3');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`missing_result: ${caseA}`));
});

test('E-C-G3 blocks an unclassified failed result', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    executionResults: [{ case_id: 'TC-CG-A', status: 'failed', failure_category: null }],
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G3');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`unclassified_failure: ${caseA}`));
});

test('E-C-G3 blocks a skipped result without a reason', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    executionResults: [
      { case_id: 'TC-CG-A', status: 'skipped', skip_reason: null },
    ],
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G3');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`missing_skip_reason: ${caseA}`));
});

test('E-C-G3 blocks a high-risk affected flake', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    flake: { cases: [{ case_id: 'TC-CG-A', flaky: true }] },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G3');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`flaky_high_priority: ${caseA}`));
});

test('E-C-G3 warns on an affected environment failure', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    executionResults: [
      {
        case_id: 'TC-CG-A',
        status: 'failed',
        failure_category: 'environment',
      },
    ],
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G3');

  assert.equal(result.status, 'pass');
  assert.ok(result.warnings.includes(`environment_failure: ${caseA}`));
});

test('E-C-G3 warns on a low-risk flake', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    cases: [
      { case_id: 'TC-CG-A', priority: 'P3' },
      { case_id: 'TC-CG-B', priority: 'P2' },
    ],
    flake: { cases: [{ case_id: 'TC-CG-A', flaky: true }] },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G3');

  assert.equal(result.status, 'pass');
  assert.ok(result.warnings.includes(`flaky_case: ${caseA}`));
});

/* ------------------------------------------------------------------ */
/* E-C-G4                                                              */
/* ------------------------------------------------------------------ */

test('E-C-G4 passes a valid review report', async (t) => {
  const { runDir } = await makeRun(t);
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.gate, 'E-C-G4');
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blockers, []);
  assert.ok(result.warnings.includes('review_isolation_manual'));
});

test('E-C-G4 fails when the review verdict is not pass', async (t) => {
  const { runDir } = await makeRun(t, {
    reviewReport: { verdict: 'fail' },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'fail');
  assert.equal(blockersMatching(result.blockers, 'review_verdict_not_pass').length, 1);
});

test('E-C-G4 fails on a blocker finding', async (t) => {
  const { runDir } = await makeRun(t, {
    reviewReport: {
      findings: [
        {
          code: 'ASSERTION_WEAK',
          severity: 'blocker',
          message: 'only checks the status code',
        },
      ],
    },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'fail');
  assert.equal(blockersMatching(result.blockers, 'review_finding_blocker').length, 1);
});

test('E-C-G4 fails on an input manifest hash mismatch', async (t) => {
  const { runDir } = await makeRun(t, {
    reviewReport: { input_manifest_hash: OTHER_HASH },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('review_input_hash_mismatch'));
});

test('E-C-G4 fails when unaffected code drifts from the baseline hash', async (t) => {
  const { runDir, pathB } = await makeRun(t);
  await editJson(join(runDir, 'artifacts', 'code-manifest.json'), (manifest) => {
    const artifacts = manifest['artifacts'] as Dict[];
    const entry = artifacts.find((item) => item['path'] === pathB);
    assert.ok(entry);
    entry['content_hash'] = OTHER_HASH;
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`unaffected_hash_drift: ${pathB}`));
});

test('E-C-G4 blocks a high-risk affected case whose code contains pytest.skip', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    codeByCase: { 'TC-CG-A': 'test_tc_stub.py' },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`case_has_skip: ${caseA}`));
});

test('E-C-G4 blocks a high-risk affected case without a passed result', async (t) => {
  const { runDir, caseA } = await makeRun(t, {
    executionResults: [{ case_id: 'TC-CG-A', status: 'failed', failure_category: 'case_defect' }],
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`case_not_passed: ${caseA}`));
});

test('E-C-G4 warns on a low-risk flake', async (t) => {
  const { runDir, caseB } = await makeRun(t, {
    flake: { cases: [{ case_id: 'TC-CG-B', flaky: true }] },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'pass');
  assert.ok(result.warnings.includes(`flaky_low_priority: ${caseB}`));
});

test('E-C-G4 blocks a HIGH coverage obligation without a waiving disposition', async (t) => {
  const { runDir } = await makeRun(t, {
    coverage: {
      obligations: [
        {
          obligation_id: 'COB-CG-1',
          risk_level: 'HIGH',
          verified: false,
          disposition: 'pending',
        },
        {
          obligation_id: 'COB-CG-2',
          risk_level: 'HIGH',
          verified: false,
          disposition: 'waived',
        },
      ],
    },
  });
  const result = checkAutomationChangeGate(runDir, 'E-C-G4');

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes('coverage_unverified: COB-CG-1'));
  assert.ok(!result.blockers.includes('coverage_unverified: COB-CG-2'));
});

/* ------------------------------------------------------------------ */
/* Determinism and gate identity                                       */
/* ------------------------------------------------------------------ */

const ALL_GATES: AutomationChangeGate[] = [
  'E-C-G1',
  'E-C-G2',
  'E-C-G3',
  'E-C-G4',
];

test('all gates are deterministic apart from checked_at', async (t) => {
  const { runDir } = await makeRun(t);
  for (const gate of ALL_GATES) {
    const first = checkAutomationChangeGate(runDir, gate);
    const second = checkAutomationChangeGate(runDir, gate);
    assert.equal(typeof first.checked_at, 'string');
    assert.deepEqual(omitCheckedAt(first), omitCheckedAt(second));
  }
});

test('each gate returns its own gate id', async (t) => {
  const { runDir } = await makeRun(t);
  for (const gate of ALL_GATES) {
    const result = checkAutomationChangeGate(runDir, gate);
    assert.equal(result.gate, gate);
  }
});
