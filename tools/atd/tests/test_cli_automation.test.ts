import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath, runCli, tempDir } from './helpers.js';
import { buildIncrementalRun } from './automation_change_helpers.js';

const DESIGN_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'design',
);

interface RunHandle {
  runDir: string;
  codeRoot: string;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

/** 最小运行目录：一条带 automation_bindings + interface_refs 的用例和一份 Interface IR。 */
async function makeRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<RunHandle> {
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
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify(
      {
        run_id: 'RUN-AUTO',
        project_id: 'PROJ-1',
        task_id: 'TASK-1',
        phases: {},
        gates: {},
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  return { runDir, codeRoot: join(runDir, 'workspace', 'code') };
}

async function runCliStep(args: string[]): Promise<void> {
  const result = await runCli(args);
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

async function prepare(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<RunHandle> {
  const handle = await makeRun(t);
  await runCliStep([
    'derive-automation-design',
    '--run-dir',
    handle.runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  await runCliStep([
    'plan-automation',
    '--run-dir',
    handle.runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  await runCliStep([
    'scaffold-automation',
    '--run-dir',
    handle.runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  return handle;
}

async function setCasePriority(runDir: string, priority: string): Promise<void> {
  const path = join(runDir, 'artifacts', 'test-case-ir.json');
  const caseIr = await readJson<Record<string, any>>(path);
  caseIr['test_cases'][0]['priority'] = priority;
  await writeFile(path, JSON.stringify(caseIr, null, 2) + '\n', 'utf8');
}

test('CLI smoke: derive → plan → scaffold → validate', async (t) => {
  const { runDir, codeRoot } = await makeRun(t);

  const derive = await runCli([
    'derive-automation-design',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  assert.equal(derive.status, 0, derive.stderr);
  const designPath = join(runDir, 'artifacts', 'automation-design-ir.json');
  const keywordPath = join(runDir, 'artifacts', 'keyword-ir.json');
  assert.ok(existsSync(designPath));
  assert.ok(existsSync(keywordPath));
  const design = await readJson<Record<string, any>>(designPath);
  assert.equal(design['artifact_type'], 'automation_design_ir');
  assert.ok((design['capabilities'] as unknown[]).length > 0);
  assert.ok((design['bindings'] as unknown[]).length > 0);

  const plan = await runCli([
    'plan-automation',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  assert.equal(plan.status, 0, plan.stderr);
  const planPath = join(runDir, 'artifacts', 'automation-plan-ir.json');
  assert.ok(existsSync(planPath));
  const planIr = await readJson<Record<string, any>>(planPath);
  assert.equal(planIr['artifact_type'], 'automation_plan_ir');
  const items = planIr['items'] as Array<Record<string, any>>;
  assert.equal(items.length, 1);
  assert.equal(items[0]['case_id'], 'TC-ORDER-001');
  assert.equal(items[0]['code_artifact'], 'tests/order/test_tc_order_001.py');

  const scaffold = await runCli([
    'scaffold-automation',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--json',
  ]);
  assert.equal(scaffold.status, 0, scaffold.stderr);
  const manifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  assert.ok(existsSync(manifestPath));
  const manifest = await readJson<Record<string, any>>(manifestPath);
  assert.equal(manifest['artifact_type'], 'code_manifest');
  assert.equal((manifest['artifacts'] as unknown[]).length, items.length + 1);
  assert.ok(existsSync(join(codeRoot, 'conftest.py')));
  assert.ok(existsSync(join(codeRoot, 'tests', 'order', 'test_tc_order_001.py')));

  const validate = await runCli([
    'validate-code',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
  const report = JSON.parse(validate.stdout) as Record<string, any>;
  assert.equal(report['status'], 'pass');
  assert.equal(report['artifact_type'], 'code_validation_report');
  assert.ok(existsSync(join(runDir, 'artifacts', 'code-validation-report.json')));
});

test('derive --dry-run writes no artifacts', async (t) => {
  const { runDir } = await makeRun(t);
  const result = await runCli([
    'derive-automation-design',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--dry-run',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout) as Record<string, any>;
  assert.equal(parsed['design']['artifact_type'], 'automation_design_ir');
  assert.ok(!existsSync(join(runDir, 'artifacts', 'automation-design-ir.json')));
  assert.ok(!existsSync(join(runDir, 'artifacts', 'keyword-ir.json')));
});

test('validate-code exits 1 for a corrupted file', async (t) => {
  const { runDir, codeRoot } = await prepare(t);
  const manifest = await readJson<Record<string, any>>(
    join(runDir, 'artifacts', 'code-manifest.json'),
  );
  const testArtifact = (manifest['artifacts'] as Array<Record<string, any>>).find(
    (artifact) => String(artifact['path']).startsWith('tests/'),
  );
  assert.ok(testArtifact);
  const target = join(codeRoot, String(testArtifact['path']));
  const source = await readFile(target, 'utf8');
  await writeFile(target, source + '\n# tampered\n', 'utf8');

  const result = await runCli(['validate-code', '--run-dir', runDir, '--json']);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout) as Record<string, any>;
  assert.equal(report['status'], 'fail');
  assert.ok(
    (report['blockers'] as string[]).some((item) => item.startsWith('hash_mismatch:')),
  );
});

test('check-automation-gate writes gate files and E-G2 distinguishes risk', async (t) => {
  const { runDir } = await prepare(t);

  const g1 = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G1',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(g1.status, 0, g1.stdout + g1.stderr);
  const g1Path = join(runDir, 'gates', 'E-G1.json');
  assert.ok(existsSync(g1Path));
  const g1Result = await readJson<Record<string, any>>(g1Path);
  assert.equal(g1Result['gate'], 'E-G1');
  assert.equal(g1Result['status'], 'pass');
  const run = await readJson<Record<string, any>>(join(runDir, 'run.json'));
  assert.equal((run['gates'] as Record<string, any>)['E-G1'], 'pass');

  // P0 仍为 stub：E-G2 阻断。
  await setCasePriority(runDir, 'P0');
  const p0 = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G2',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(p0.status, 1);
  const g2Path = join(runDir, 'gates', 'E-G2.json');
  assert.ok(existsSync(g2Path));
  const g2 = await readJson<Record<string, any>>(g2Path);
  assert.equal(g2['gate'], 'E-G2');
  assert.equal(g2['status'], 'fail');
  assert.ok(
    (g2['blockers'] as string[]).includes('high_risk_stub: TC-ORDER-001'),
  );

  // P2 stub：E-G2 通过但给出警告。
  await setCasePriority(runDir, 'P2');
  const p2 = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G2',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(p2.status, 0);
  const g2Low = await readJson<Record<string, any>>(g2Path);
  assert.equal(g2Low['status'], 'pass');
  assert.ok(
    (g2Low['warnings'] as string[]).includes('low_priority_stub: TC-ORDER-001'),
  );
});

test('check-automation-gate E-C-G3 blocks mock evidence in an assurance run despite --allow-mock', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    provider: 'mock-pytest',
  });
  const runJsonPath = join(run.runDir, 'run.json');
  const runJson = await readJson<Record<string, any>>(runJsonPath);
  runJson['assurance_scope'] = 'assurance';
  await writeFile(runJsonPath, JSON.stringify(runJson, null, 2) + '\n', 'utf8');

  const result = await runCli([
    'check-automation-gate',
    '--gate',
    'E-C-G3',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    baseline,
    '--allow-mock',
    '--json',
  ]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const gate = await readJson<Record<string, any>>(
    join(run.runDir, 'gates', 'E-C-G3.json'),
  );
  assert.equal(gate['status'], 'fail');
  assert.ok(
    (gate['blockers'] as string[]).includes('mock_evidence_requires_conformance'),
  );
});

test('check-automation-gate E-C-G3 allows mock evidence in a contract run', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    provider: 'mock-pytest',
  });

  const result = await runCli([
    'check-automation-gate',
    '--gate',
    'E-C-G3',
    '--run-dir',
    run.runDir,
    '--baseline-dir',
    baseline,
    '--allow-mock',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const gate = await readJson<Record<string, any>>(
    join(run.runDir, 'gates', 'E-C-G3.json'),
  );
  assert.equal(gate['status'], 'pass');
});
