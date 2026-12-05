import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { repoPath, runCli, tempDir } from './helpers.js';

const DESIGN_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'design',
);
const CHANGE_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'change',
);

type Dict = Record<string, any>;

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function cliOk(args: string[]): Promise<string> {
  const result = await runCli(args);
  assert.equal(
    result.status,
    0,
    `${args.join(' ')}\n${result.stdout}\n${result.stderr}`,
  );
  return result.stdout;
}

interface BuiltRun {
  runDir: string;
  artifacts: string;
  codeRoot: string;
  caseId: string;
  codeArtifact: string;
}

/** 完整 P2/P3 链，用例为 P0：derive → plan → scaffold。 */
async function buildP0Run(t: TestContext): Promise<BuiltRun> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifacts = join(runDir, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(DESIGN_FIXTURES, 'case-ir-basic.json'),
    join(artifacts, 'test-case-ir.json'),
  );
  await copyFile(
    join(DESIGN_FIXTURES, 'interface-ir-orders.json'),
    join(artifacts, 'interface-ir-orders.json'),
  );

  const caseIr = await readJson<Dict>(join(artifacts, 'test-case-ir.json'));
  caseIr['test_cases'][0]['priority'] = 'P0';
  await writeJson(join(artifacts, 'test-case-ir.json'), caseIr);

  await cliOk([
    'derive-automation-design',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  await cliOk([
    'plan-automation',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--task',
    'TASK-1',
    '--json',
  ]);
  await cliOk([
    'scaffold-automation',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--task',
    'TASK-1',
    '--json',
  ]);

  const plan = await readJson<Dict>(join(artifacts, 'automation-plan-ir.json'));
  const item = (plan['items'] as Dict[])[0];
  return {
    runDir,
    artifacts,
    codeRoot: join(runDir, 'workspace', 'code'),
    caseId: String(item['case_id']),
    codeArtifact: String(item['code_artifact']),
  };
}

/** 用一条满足 E-G4 的真实实现替换 stub，并同步清单哈希。 */
async function installRealCode(run: BuiltRun): Promise<void> {
  const absolute = join(run.codeRoot, run.codeArtifact);
  await mkdir(join(absolute, '..'), { recursive: true });
  await writeFile(
    absolute,
    [
      'from conftest import case',
      '',
      '',
      `@case(case_id="${run.caseId}", priority="P0")`,
      'def test_case():',
      '    result = {"status": "ok", "order_id": "ORD-1"}',
      '    assert result["status"] == "ok"',
      '    assert result["order_id"] == "ORD-1"',
      '',
    ].join('\n'),
    'utf8',
  );
  await cliOk(['sync-automation-code', '--run-dir', run.runDir, '--json']);
}

async function executeMock(
  runDir: string,
  options: { results?: Dict[]; append?: boolean } = {},
): Promise<void> {
  const args = [
    'execute-automation',
    '--run-dir',
    runDir,
    '--provider',
    'mock-pytest',
  ];
  if (options.results !== undefined) {
    const path = join(runDir, 'mock-results.json');
    await writeJson(path, options.results);
    args.push('--mock-results', path);
  }
  if (options.append === true) args.push('--append');
  args.push('--json');
  await cliOk(args);
}

function reviewReport(inputManifestHash: string, target: string): Dict {
  return {
    artifact_id: 'ARR-E2E-1',
    artifact_type: 'automation_review_report',
    schema_version: '1.0',
    project_id: 'PROJ-1',
    task_id: 'TASK-1',
    source_refs: [
      { artifact_type: 'code_manifest', path: 'artifacts/code-manifest.json' },
    ],
    created_by: 'automation-reviewer',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: 'sha256:' + 'e'.repeat(64),
    status: 'approved',
    quality_status: 'passed',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: inputManifestHash,
    findings: [],
    target_artifacts: [target],
    checked_at: '2026-12-05T10:00:00Z',
  };
}

test('flake loop: append twice, analyze, E-G3 blocks then --allow-flaky warns', async (t) => {
  const run = await buildP0Run(t);

  await executeMock(run.runDir);
  await executeMock(run.runDir, {
    append: true,
    results: [
      {
        case_id: run.caseId,
        status: 'failed',
        failure_category: 'sut_bug',
        message: 'order total mismatch',
      },
    ],
  });

  // mock 适配器不启动 Python；报告只含 mock-pytest 的 runs。
  const execution = await readJson<Dict>(
    join(run.artifacts, 'execution-report-ir.json'),
  );
  const runs = execution['runs'] as Dict[];
  assert.equal(runs.length, 2);
  for (const item of runs) {
    assert.equal(item['adapter'], 'mock-pytest');
  }
  assert.ok(!existsSync(join(run.runDir, 'logs')));

  await cliOk(['analyze-flakes', '--run-dir', run.runDir, '--json']);
  assert.ok(existsSync(join(run.artifacts, 'flake-report-ir.json')));

  const blocked = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G3',
    '--run-dir',
    run.runDir,
    '--allow-mock',
    '--json',
  ]);
  assert.equal(blocked.status, 1);
  assert.ok(
    ((JSON.parse(blocked.stdout) as Dict)['blockers'] as string[]).includes(
      `flaky_case: ${run.caseId}`,
    ),
  );

  const allowed = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G3',
    '--run-dir',
    run.runDir,
    '--allow-mock',
    '--allow-flaky',
    '--json',
  ]);
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
  const allowedResult = JSON.parse(allowed.stdout) as Dict;
  assert.deepEqual(allowedResult['blockers'], []);
  assert.ok(
    (allowedResult['warnings'] as string[]).includes(
      `flaky_case: ${run.caseId}`,
    ),
  );
});

test('review loop: valid report passes E-G4 and a blocker finding fails it', async (t) => {
  const run = await buildP0Run(t);
  await installRealCode(run);
  await executeMock(run.runDir);

  const input = JSON.parse(
    await cliOk([
      'automation-review-input',
      '--run-dir',
      run.runDir,
      '--json',
    ]),
  ) as Dict;
  const hash = String(input['input_manifest_hash']);
  assert.deepEqual(input['missing'], []);

  const reportPath = join(run.artifacts, 'automation-review-report.json');
  await writeJson(reportPath, reviewReport(hash, run.codeArtifact));

  const passed = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G4',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.equal((JSON.parse(passed.stdout) as Dict)['status'], 'pass');
  assert.ok(existsSync(join(run.runDir, 'gates', 'E-G4.json')));

  // 加入 blocker finding 后，即使 verdict 仍为 pass 也必须失败。
  const failing = reviewReport(hash, run.codeArtifact);
  failing['findings'] = [
    {
      code: 'HIDDEN_SKIP',
      severity: 'blocker',
      message: 'test silently skips on setup failure',
      case_id: run.caseId,
      evidence: [`${run.codeArtifact}:5`],
    },
  ];
  await writeJson(reportPath, failing);

  const blocked = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G4',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  assert.equal(blocked.status, 1);
  const blockers = (JSON.parse(blocked.stdout) as Dict)['blockers'] as string[];
  assert.ok(blockers.some((item) => item.includes('HIDDEN_SKIP')));
});

test('change set: changed case maps to affected code and unchanged hash is preserved', async (t) => {
  const dir = await tempDir(t);
  const baselineDir = join(dir.path, 'baseline');
  const runDir = join(dir.path, 'run');
  await cp(
    join(CHANGE_FIXTURES, 'baseline', 'artifacts'),
    join(baselineDir, 'artifacts'),
    { recursive: true },
  );
  await cp(
    join(CHANGE_FIXTURES, 'run', 'artifacts'),
    join(runDir, 'artifacts'),
    { recursive: true },
  );

  const output = JSON.parse(
    await cliOk([
      'automation-change-set',
      '--baseline-dir',
      baselineDir,
      '--run-dir',
      runDir,
      '--json',
    ]),
  ) as Dict;

  assert.ok((output['cases']['changed'] as string[]).includes('TC-1'));
  assert.ok(
    (output['code']['affected'] as string[]).includes(
      'tests/order/test_tc_1.py',
    ),
  );
  const stable = (output['code']['unaffected'] as Dict[]).find(
    (entry) => entry['path'] === 'tests/order/test_tc_4.py',
  );
  assert.ok(stable);
  assert.equal(stable['content_hash'], stable['baseline_content_hash']);
  assert.ok(
    existsSync(join(runDir, 'artifacts', 'automation-change-set.json')),
  );
});
