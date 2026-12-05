import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { canonicalJson, sha256Text } from '../common.js';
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

async function cliOk(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const result = await runCli(args);
  assert.equal(
    result.status,
    0,
    `${args.join(' ')}\n${result.stdout}\n${result.stderr}`,
  );
  return { stdout: result.stdout, stderr: result.stderr };
}

interface BuiltRun {
  runDir: string;
  artifacts: string;
  codeRoot: string;
}

/** P2 静态链（通过 CLI）：derive → plan → scaffold。 */
async function buildRun(t: TestContext): Promise<BuiltRun> {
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

  return { runDir, artifacts, codeRoot: join(runDir, 'workspace', 'code') };
}

/** 把脚手架 stub 替换为满足 E-G4 的真实实现，并同步清单哈希。 */
async function installRealTestCode(run: BuiltRun): Promise<void> {
  const plan = await readJson<Dict>(
    join(run.artifacts, 'automation-plan-ir.json'),
  );
  const item = (plan['items'] as Dict[])[0];
  const caseId = String(item['case_id']);
  const artifact = String(item['code_artifact']);
  const absolute = join(run.codeRoot, artifact);
  await mkdir(join(absolute, '..'), { recursive: true });
  await writeFile(
    absolute,
    [
      'from conftest import case',
      '',
      '',
      `@case(case_id="${caseId}", priority="P1")`,
      `def test_${caseId.toLowerCase().replace(/-/g, '_')}():`,
      '    result = {"status": "ok", "order_id": "ORD-1"}',
      '    assert result["status"] == "ok"',
      '    assert result["order_id"] == "ORD-1"',
      '',
    ].join('\n'),
    'utf8',
  );
  await cliOk([
    'sync-automation-code',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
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

function reviewReport(
  inputManifestHash: string,
  overrides: Dict = {},
): Dict {
  return {
    artifact_id: 'ARR-CLI-1',
    artifact_type: 'automation_review_report',
    schema_version: '1.0',
    project_id: 'PROJ-1',
    task_id: 'TASK-1',
    source_refs: [
      {
        artifact_type: 'code_manifest',
        path: 'artifacts/code-manifest.json',
      },
    ],
    created_by: 'automation-reviewer',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash:
      'sha256:' + 'd'.repeat(64),
    status: 'approved',
    quality_status: 'passed',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: inputManifestHash,
    findings: [],
    target_artifacts: ['tests/order/test_tc_order_001.py'],
    checked_at: '2026-12-05T10:00:00Z',
    ...overrides,
  };
}

test('automation-review-input is stable and matches the review report hash', async (t) => {
  const run = await buildRun(t);
  await installRealTestCode(run);
  await executeMock(run.runDir);

  const first = await cliOk([
    'automation-review-input',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  const second = await cliOk([
    'automation-review-input',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  const firstOut = JSON.parse(first.stdout) as Dict;
  const secondOut = JSON.parse(second.stdout) as Dict;
  assert.equal(
    firstOut['input_manifest_hash'],
    secondOut['input_manifest_hash'],
  );
  assert.deepEqual(firstOut['missing'], []);

  // 独立复算：三段 content_hash 的规范化哈希。
  const plan = await readJson<Dict>(
    join(run.artifacts, 'automation-plan-ir.json'),
  );
  const manifest = await readJson<Dict>(
    join(run.artifacts, 'code-manifest.json'),
  );
  const execution = await readJson<Dict>(
    join(run.artifacts, 'execution-report-ir.json'),
  );
  const expected = sha256Text(
    canonicalJson({
      code_manifest_hash: manifest['content_hash'],
      execution_report_hash: execution['content_hash'],
      plan_hash: plan['content_hash'],
    }),
  );
  assert.equal(firstOut['input_manifest_hash'], expected);

  // 评审报告必须绑定同一个哈希。
  const report = reviewReport(expected);
  await writeJson(
    join(run.artifacts, 'automation-review-report.json'),
    report,
  );
  const written = await readJson<Dict>(
    join(run.artifacts, 'automation-review-report.json'),
  );
  assert.equal(written['input_manifest_hash'], firstOut['input_manifest_hash']);
});

test('E-G4 passes a valid review and fails on hash mismatch or blocker finding', async (t) => {
  const run = await buildRun(t);
  await installRealTestCode(run);
  await executeMock(run.runDir);

  const input = JSON.parse(
    (
      await cliOk([
        'automation-review-input',
        '--run-dir',
        run.runDir,
        '--json',
      ])
    ).stdout,
  ) as Dict;
  const hash = String(input['input_manifest_hash']);

  await writeJson(
    join(run.artifacts, 'automation-review-report.json'),
    reviewReport(hash),
  );
  const passed = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G4',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.equal(
    (JSON.parse(passed.stdout) as Dict)['status'],
    'pass',
  );
  assert.ok(existsSync(join(run.runDir, 'gates', 'E-G4.json')));

  // 输入哈希失配：必须阻断。
  await writeJson(
    join(run.artifacts, 'automation-review-report.json'),
    reviewReport('sha256:' + 'a'.repeat(64)),
  );
  const mismatch = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G4',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  assert.equal(mismatch.status, 1);
  assert.ok(
    (JSON.parse(mismatch.stdout) as Dict)['blockers'].includes(
      'review_input_hash_mismatch',
    ),
  );

  // blocker finding：即使 verdict=pass 也必须阻断。
  await writeJson(
    join(run.artifacts, 'automation-review-report.json'),
    reviewReport(hash, {
      findings: [
        {
          code: 'ASSERTION_WEAK',
          severity: 'blocker',
          message: 'only asserts the HTTP status code',
          case_id: 'TC-ORDER-001',
          evidence: ['tests/order/test_tc_order_001.py:6'],
        },
      ],
    }),
  );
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
  assert.ok(blockers.some((item) => item.includes('ASSERTION_WEAK')));
});

test('execute-automation --append preserves runs and analyze-flakes writes the report', async (t) => {
  const run = await buildRun(t);

  await executeMock(run.runDir);
  const plan = await readJson<Dict>(
    join(run.artifacts, 'automation-plan-ir.json'),
  );
  const caseId = String((plan['items'] as Dict[])[0]['case_id']);
  await executeMock(run.runDir, {
    append: true,
    results: [
      {
        case_id: caseId,
        status: 'failed',
        failure_category: 'sut_bug',
        message: 'order total mismatch',
      },
    ],
  });

  const execution = await readJson<Dict>(
    join(run.artifacts, 'execution-report-ir.json'),
  );
  const runs = execution['runs'] as Dict[];
  assert.equal(runs.length, 2);
  assert.equal(
    runs.map((item) => item['results'][0]['status']).sort().join(','),
    'failed,passed',
  );

  const analyzed = await cliOk([
    'analyze-flakes',
    '--run-dir',
    run.runDir,
    '--json',
  ]);
  const output = JSON.parse(analyzed.stdout) as Dict;
  assert.ok(existsSync(join(run.artifacts, 'flake-report-ir.json')));
  assert.equal(output['summary']['flaky'], 1);
  assert.equal(output['summary']['high_risk_flaky'], 1);
});

test('E-G3 blocks a high-risk flake and --allow-flaky downgrades it', async (t) => {
  const run = await buildRun(t);
  const plan = await readJson<Dict>(
    join(run.artifacts, 'automation-plan-ir.json'),
  );
  const caseId = String((plan['items'] as Dict[])[0]['case_id']);

  await executeMock(run.runDir);
  await executeMock(run.runDir, {
    append: true,
    results: [
      {
        case_id: caseId,
        status: 'failed',
        failure_category: 'sut_bug',
        message: 'order total mismatch',
      },
    ],
  });
  await cliOk([
    'analyze-flakes',
    '--run-dir',
    run.runDir,
    '--json',
  ]);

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
  const blockedResult = JSON.parse(blocked.stdout) as Dict;
  assert.ok(
    (blockedResult['blockers'] as string[]).includes(`flaky_case: ${caseId}`),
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
    (allowedResult['warnings'] as string[]).includes(`flaky_case: ${caseId}`),
  );
});

test('automation-change-set writes the change set and reports counts', async (t) => {
  const dir = await tempDir(t);
  const baselineDir = join(dir.path, 'baseline');
  const runDir = join(dir.path, 'run');
  await cp(join(CHANGE_FIXTURES, 'baseline', 'artifacts'), join(baselineDir, 'artifacts'), {
    recursive: true,
  });
  await cp(join(CHANGE_FIXTURES, 'run', 'artifacts'), join(runDir, 'artifacts'), {
    recursive: true,
  });

  const result = await cliOk([
    'automation-change-set',
    '--baseline-dir',
    baselineDir,
    '--run-dir',
    runDir,
    '--json',
  ]);
  const output = JSON.parse(result.stdout) as Dict;
  const summary = output['summary'] as Dict;
  assert.equal(summary['added'], 1);
  assert.equal(summary['removed'], 1);
  assert.ok((summary['changed'] as number) >= 1);
  assert.ok(
    (output['code']['affected'] as string[]).includes(
      'tests/order/test_tc_1.py',
    ),
  );

  const changeSetPath = join(runDir, 'artifacts', 'automation-change-set.json');
  assert.equal(output['change_set_path'], changeSetPath);
  assert.ok(existsSync(changeSetPath));
  const changeSet = await readJson<Dict>(changeSetPath);
  assert.equal(changeSet['artifact_type'], 'automation_change_set');

  const unaffected = changeSet['code']['unaffected'] as Dict[];
  const stable = unaffected.find(
    (entry) => entry['path'] === 'tests/order/test_tc_4.py',
  );
  assert.ok(stable);
  assert.equal(stable['content_hash'], stable['baseline_content_hash']);
});
