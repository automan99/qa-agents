import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { checkCoverageInvariants } from '../../../conformance/run_conformance.js';
import { requiresObligationLedger } from '../../../evaluation/run_golden_eval.js';
import { initRun } from '../init_run.js';
import { migrate_coverage_profile } from '../migrate.js';
import { readJson, tempDir } from './helpers.js';

// conformance/run_conformance.ts 与 evaluation/run_golden_eval.ts 在被导入时
// 会执行 main(process.argv.slice(2))。测试进程没有 CLI 参数，main 返回 2 并
// 写入 process.exitCode；清除该副作用，让 node:test 决定最终退出码。
process.exitCode = 0;

type Obj = Record<string, any>;

function writeLegacyRun(runDir: string, overrides: Obj = {}): void {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  const run: Obj = {
    run_id: 'R1',
    project_id: 'P1',
    dag: 'first-design',
    phases: {},
    artifacts: [],
    gates: {},
    created_at: '2026-12-04T00:00:00Z',
  };
  Object.assign(run, overrides);
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(run), 'utf8');
}

function writeRequirementIr(
  runDir: string,
  requirements: Array<Record<string, any>>,
): void {
  writeFileSync(
    join(runDir, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({
      artifact_type: 'requirement_ir',
      schema_version: '1.0',
      requirements,
    }),
    'utf8',
  );
}

const BASIC_REQUIREMENT = {
  id: 'REQ-1',
  status: 'active',
  boundaries: [{ field: 'amount' }],
};

test('migrate marks legacy and generates pending', async (t) => {
  const dir = await tempDir(t);
  const run = dir.path;
  writeLegacyRun(run);
  writeRequirementIr(run, [BASIC_REQUIREMENT]);

  const result = migrate_coverage_profile(run, true);

  assert.equal(result['status'], 'pass', JSON.stringify(result['errors']));
  const runData = (await readJson(join(run, 'run.json'))) as Obj;
  assert.equal(runData['coverage_profile'], 'obligation-v1');
  const ledger = (await readJson(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
  )) as Obj;
  assert.ok(
    (ledger['obligations'] as Obj[]).some(
      (obligation) => obligation['status'] === 'pending',
    ),
  );
});

test('dry run reports without writing', async (t) => {
  const dir = await tempDir(t);
  const run = dir.path;
  writeLegacyRun(run);
  writeRequirementIr(run, [BASIC_REQUIREMENT]);
  const before = readFileSync(join(run, 'run.json'), 'utf8');

  const result = migrate_coverage_profile(run, false);

  assert.equal(result['status'], 'pass', JSON.stringify(result['errors']));
  assert.equal(result['applied'], false);
  assert.equal(readFileSync(join(run, 'run.json'), 'utf8'), before);
  assert.ok(!existsSync(join(run, 'artifacts', 'coverage-obligation-ir.json')));
  assert.ok((result['summary'] as Obj)['total']! > 0);
  assert.ok(result['pending']);
});

test('deprecated sources are recorded as exclusions', async (t) => {
  const dir = await tempDir(t);
  const run = dir.path;
  writeLegacyRun(run);
  writeRequirementIr(run, [
    BASIC_REQUIREMENT,
    {
      id: 'REQ-OLD',
      status: 'deprecated',
      boundaries: [{ min: 1, max: 10 }],
    },
  ]);

  const result = migrate_coverage_profile(run, true);

  assert.equal(result['status'], 'pass', JSON.stringify(result['errors']));
  const ledger = (await readJson(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
  )) as Obj;
  const exclusions = ledger['exclusions'] as Obj[];
  assert.ok(
    exclusions.some(
      (entry) =>
        entry['row_id'] === 'REQ-OLD' && entry['reason'] === 'deprecated',
    ),
    JSON.stringify(exclusions),
  );
  assert.ok(
    !(ledger['obligations'] as Obj[]).some(
      (obligation) =>
        ((obligation['target'] as Obj | undefined) ?? {})['id'] === 'REQ-OLD',
    ),
  );
});

test('apply is idempotent for obligation profile', async (t) => {
  const dir = await tempDir(t);
  const run = dir.path;
  writeLegacyRun(run);
  writeRequirementIr(run, [BASIC_REQUIREMENT]);

  const first = migrate_coverage_profile(run, true);
  const ledgerPath = join(run, 'artifacts', 'coverage-obligation-ir.json');
  const firstLedger = readFileSync(ledgerPath, 'utf8');
  const second = migrate_coverage_profile(run, true);

  assert.equal(second['status'], 'pass', JSON.stringify(second['errors']));
  assert.equal(second['previous_profile'], 'obligation-v1');
  assert.deepEqual(second['summary'], first['summary']);
  assert.equal(readFileSync(ledgerPath, 'utf8'), firstLedger);
});

test('missing run json fails without writing', async (t) => {
  const dir = await tempDir(t);
  const run = dir.path;
  mkdirSync(join(run, 'artifacts'));
  const result = migrate_coverage_profile(run, true);
  assert.equal(result['status'], 'fail');
  assert.ok((result['errors'] as string[]).length > 0);
  assert.ok(!existsSync(join(run, 'artifacts', 'coverage-obligation-ir.json')));
});

test('run without structured sources is refused', async (t) => {
  const dir = await tempDir(t);
  const run = dir.path;
  writeLegacyRun(run);

  const result = migrate_coverage_profile(run, true);

  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) =>
      error.includes('结构化来源'),
    ),
    result['errors'],
  );
  const runData = (await readJson(join(run, 'run.json'))) as Obj;
  assert.ok(!('coverage_profile' in runData));
  assert.ok(!existsSync(join(run, 'artifacts', 'coverage-obligation-ir.json')));
});

test('new runs default to obligation profile', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  const run = (await readJson(join(runDir, 'run.json'))) as Obj;
  assert.equal(run['coverage_profile'], 'obligation-v1');
});

function ledgerFor(risk = 'CRITICAL'): Obj {
  return {
    artifact_type: 'coverage_obligation_ir',
    obligations: [
      {
        obligation_id: 'COB-T-1',
        risk_level: risk,
        status: 'uncovered',
      },
    ],
  };
}

function invariants(): Obj {
  return {
    coverage: {
      require_no_high_risk_uncovered_or_stale: true,
    },
  };
}

test('conformance skips v2 invariants for explicit legacy', () => {
  const artifacts: Record<string, any> = {
    coverage_obligation_ir: ledgerFor(),
    coverage_profile: 'legacy',
  };
  const problems = checkCoverageInvariants(artifacts, invariants());
  assert.deepEqual(problems, []);
});

test('conformance enforces v2 invariants without legacy', () => {
  const artifacts = { coverage_obligation_ir: ledgerFor() };
  const problems = checkCoverageInvariants(artifacts, invariants());
  assert.ok(
    problems.some((problem) => problem.includes('coverage:')),
    JSON.stringify(problems),
  );
});

test('golden eval requires ledger only for v2 runs', () => {
  const requirementIr: Record<string, any> = {
    artifact_type: 'requirement_ir',
  };
  assert.equal(
    requiresObligationLedger({}, { test_case_ir: { schema_version: '1.0' } }),
    false,
  );
  assert.equal(
    requiresObligationLedger(
      { coverage_profile: 'legacy' },
      { test_case_ir: { schema_version: '2.0' } },
    ),
    false,
  );
  assert.equal(
    requiresObligationLedger(
      { coverage_profile: 'obligation-v1' },
      requirementIr,
    ),
    true,
  );
  assert.equal(
    requiresObligationLedger({}, { test_case_ir: { schema_version: '2.0' } }),
    true,
  );
});

test('golden eval reports missing ledger for v2 run', () => {
  const artifacts = { requirement_ir: { artifact_type: 'requirement_ir' } };
  assert.equal(
    requiresObligationLedger(
      { coverage_profile: 'obligation-v1' },
      artifacts,
    ),
    true,
  );
});
