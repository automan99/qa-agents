import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  checkAutomationDesignGate,
  deriveAutomationDesign,
} from '../automation_design.js';
import { planAutomation } from '../automation_plan.js';
import { scaffoldAutomation } from '../automation_scaffold.js';
import { checkAutomationCodeGate, validateCode } from '../code_validate.js';
import { sha256File } from '../common.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

const DESIGN_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'design',
);
const SCHEMAS = repoPath('schemas');

interface AutoRun {
  runDir: string;
  codeRoot: string;
  design: Record<string, unknown>;
  keywordIr: Record<string, unknown>;
  plan: Record<string, unknown>;
  manifest: Record<string, any>;
  report: Record<string, any>;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function buildAutomationRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<AutoRun> {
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

  const derived = deriveAutomationDesign({ runDir, projectId: 'PROJ-1' });
  const planned = planAutomation({
    runDir,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });
  const scaffolded = scaffoldAutomation({
    runDir,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });
  const validated = validateCode({ runDir });

  return {
    runDir,
    codeRoot: join(runDir, 'workspace', 'code'),
    design: derived.design,
    keywordIr: derived.keywordIr,
    plan: planned.plan,
    manifest: scaffolded.manifest as Record<string, any>,
    report: validated.report as Record<string, any>,
  };
}

async function setCasePriority(runDir: string, priority: string): Promise<void> {
  const path = join(runDir, 'artifacts', 'test-case-ir.json');
  const caseIr = await readJson<Record<string, any>>(path);
  caseIr['test_cases'][0]['priority'] = priority;
  await writeFile(path, JSON.stringify(caseIr, null, 2) + '\n', 'utf8');
}

test('automation chain writes design, plan, scaffold, and a passing validation report', async (t) => {
  const run = await buildAutomationRun(t);
  const artifacts = join(run.runDir, 'artifacts');

  for (const name of [
    'automation-design-ir.json',
    'keyword-ir.json',
    'automation-plan-ir.json',
    'code-manifest.json',
    'code-validation-report.json',
  ]) {
    assert.ok(existsSync(join(artifacts, name)), name);
  }

  assert.equal(run.report['status'], 'pass');
  assert.deepEqual(run.report['blockers'], []);
  assert.ok((run.plan['items'] as unknown[]).length >= 1);

  const designErrors = validateArtifact(
    run.design,
    join(SCHEMAS, 'automation-design-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(designErrors, []);
  const keywordErrors = validateArtifact(
    run.keywordIr,
    join(SCHEMAS, 'keyword-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(keywordErrors, []);
  const planErrors = validateArtifact(
    run.plan,
    join(SCHEMAS, 'automation-plan-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(planErrors, []);
  const manifestErrors = validateArtifact(
    run.manifest,
    join(SCHEMAS, 'code-manifest.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(manifestErrors, []);
  const reportErrors = validateArtifact(
    run.report,
    join(SCHEMAS, 'code-validation-report.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(reportErrors, []);
});

test('generated files carry case metadata, stubs, and manifest hashes', async (t) => {
  const run = await buildAutomationRun(t);
  const artifacts = run.manifest['artifacts'] as Array<Record<string, any>>;
  assert.ok(artifacts.length >= 2);

  for (const artifact of artifacts) {
    const absolute = join(run.codeRoot, String(artifact['path']));
    assert.ok(existsSync(absolute), String(artifact['path']));
    assert.equal(artifact['content_hash'], await sha256File(absolute));

    const source = await readFile(absolute, 'utf8');
    if (String(artifact['path']).endsWith('conftest.py')) {
      assert.ok(source.includes('def case('));
      continue;
    }
    assert.ok(source.includes('@case('));
    assert.ok(source.includes('pytest.skip("stub: not implemented")'));
    assert.ok(source.includes('case_id="TC-ORDER-001"'));
  }
});

test('E-G1 passes when every case is bound and no high-risk unresolved exists', async (t) => {
  const run = await buildAutomationRun(t);
  const gate = checkAutomationDesignGate(run.runDir);
  assert.equal(gate.gate, 'E-G1');
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
});

test('E-G2 blocks a high-risk stub and allows a low-priority stub', async (t) => {
  const run = await buildAutomationRun(t);

  // 初始 fixture 为 P1：高风险 stub 必须阻断。
  await setCasePriority(run.runDir, 'P0');
  const high = checkAutomationCodeGate(run.runDir);
  assert.equal(high.gate, 'E-G2');
  assert.equal(high.status, 'fail');
  assert.ok(high.blockers.includes('high_risk_stub: TC-ORDER-001'));

  // 降为 P2：同一份 stub 只产生警告。
  await setCasePriority(run.runDir, 'P2');
  const low = checkAutomationCodeGate(run.runDir);
  assert.equal(low.status, 'pass');
  assert.deepEqual(low.blockers, []);
  assert.ok(low.warnings.includes('low_priority_stub: TC-ORDER-001'));
});
