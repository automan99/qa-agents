import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';

import { sha256Text, ValueError } from '../common.js';
import { validateArtifact } from '../validate.js';
import { planWorkflow } from '../workflow_router.js';
import { repoPath, tempDir } from './helpers.js';

/* ------------------------------------------------------------------ */
/* 测试夹具                                                            */
/* ------------------------------------------------------------------ */

async function writeDoc(root: string, name: string, content: string): Promise<string> {
  const path = join(root, 'docs', name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
  return path;
}

interface BaselineDocument {
  name: string;
  path: string;
  sha256: string;
}

function baselineDocument(path: string, content: string): BaselineDocument {
  return { name: basename(path), path, sha256: sha256Text(content) };
}

async function writeBaseline(
  root: string,
  projectId: string,
  baselineId: string,
  documents: BaselineDocument[],
): Promise<string> {
  const dir = join(root, '.atd', 'projects', projectId, 'baselines', baselineId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'manifest.json'),
    JSON.stringify({ baseline_id: baselineId, documents }, null, 2) + '\n',
    'utf8',
  );
  return dir;
}

async function writeRun(
  root: string,
  projectId: string,
  runId: string,
  run: Record<string, unknown>,
): Promise<string> {
  const dir = join(root, '.atd', 'projects', projectId, 'runs', runId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'run.json'), JSON.stringify(run, null, 2) + '\n', 'utf8');
  return dir;
}

function kinds(plan: ReturnType<typeof planWorkflow>): string[] {
  return plan.steps.map((step) => step.kind);
}

const SCHEMAS = repoPath('schemas');

/* ------------------------------------------------------------------ */
/* 路由规则                                                            */
/* ------------------------------------------------------------------ */

test('no baseline + automation off → first-design, confirmation required', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'off',
  });

  assert.equal(plan.intent, 'first-design');
  assert.deepEqual(kinds(plan), ['first-design']);
  assert.equal(plan.steps[0]?.step_id, 'S1');
  assert.equal(plan.steps[0]?.enabled, true);
  assert.match(plan.steps[0]?.reason ?? '', /no baseline/);
  assert.equal(plan.confirmation.required, true);
  assert.equal(plan.confirmation.decision_id, null);
  assert.equal(plan.detected.baseline, null);
  assert.equal(plan.detected.automation_profile, 'off');
});

test('no baseline + automation full → first-design + automation', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'full',
  });

  assert.equal(plan.intent, 'first-design');
  assert.deepEqual(kinds(plan), ['first-design', 'automation']);
  assert.deepEqual(
    plan.steps.map((step) => step.step_id),
    ['S1', 'S2'],
  );
  assert.match(plan.steps[1]?.reason ?? '', /automation=full/);
  assert.equal(plan.confirmation.required, true);
});

test('baseline + changed doc + automation full → change + automation-change', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');
  await writeBaseline(path, 'P1', 'BL-1', [baselineDocument(doc, '# v1\n')]);
  await writeFile(doc, '# v2\n', 'utf8');

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'full',
  });

  assert.equal(plan.intent, 'change');
  assert.deepEqual(kinds(plan), ['change', 'automation-change']);
  assert.deepEqual(plan.detected.doc_changes, [doc]);
  assert.deepEqual(plan.detected.baseline, {
    id: 'BL-1',
    path: join(path, '.atd', 'projects', 'P1', 'baselines', 'BL-1'),
  });
  assert.equal(plan.confirmation.required, true);
});

test('baseline + unchanged docs + automation full → automation', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');
  await writeBaseline(path, 'P1', 'BL-1', [baselineDocument(doc, '# v1\n')]);

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'full',
  });

  assert.equal(plan.intent, 'automation');
  assert.deepEqual(kinds(plan), ['automation']);
  assert.deepEqual(plan.detected.doc_changes, []);
  assert.equal(plan.confirmation.required, true);
});

test('baseline + unchanged docs + automation off → noop with empty steps', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');
  await writeBaseline(path, 'P1', 'BL-1', [baselineDocument(doc, '# v1\n')]);

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'off',
  });

  assert.equal(plan.intent, 'noop');
  assert.deepEqual(plan.steps, []);
  assert.equal(plan.reason, 'no changes and automation not requested');
  assert.equal(plan.confirmation.required, false);
});

test('automation auto is kept in detected but selects steps like off', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');
  await writeBaseline(path, 'P1', 'BL-1', [baselineDocument(doc, '# v1\n')]);

  const plan = planWorkflow({ projectId: 'P1', docs: [doc], root: join(path, '.atd') });

  assert.equal(plan.intent, 'noop');
  assert.deepEqual(plan.steps, []);
  assert.equal(plan.detected.automation_profile, 'auto');
});

test('explicit intent design on existing baseline → first-design override', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v2\n');
  await writeBaseline(path, 'P1', 'BL-1', [baselineDocument(doc, '# v1\n')]);

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'off',
    intent: 'design',
  });

  assert.equal(plan.intent, 'first-design');
  assert.deepEqual(kinds(plan), ['first-design']);
  assert.match(plan.steps[0]?.reason ?? '', /intent=design/);
  assert.match(plan.steps[0]?.reason ?? '', /override/);
  assert.equal(plan.confirmation.required, true);
});

test('explicit intent change with no baseline throws', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');

  assert.throws(
    () =>
      planWorkflow({
        projectId: 'P1',
        docs: [doc],
        root: join(path, '.atd'),
        intent: 'change',
      }),
    (error: unknown) =>
      error instanceof ValueError && /no baseline for change/.test(error.message),
  );
});

test('explicit intent automation with no baseline throws', async (t) => {
  const { path } = await tempDir(t);

  assert.throws(
    () =>
      planWorkflow({
        projectId: 'P1',
        docs: [],
        root: join(path, '.atd'),
        intent: 'automation',
      }),
    (error: unknown) =>
      error instanceof ValueError && /no baseline for automation/.test(error.message),
  );
});

/* ------------------------------------------------------------------ */
/* resume                                                              */
/* ------------------------------------------------------------------ */

test('resume from run.json workflow_plan.current_step marks completed steps', async (t) => {
  const { path } = await tempDir(t);
  await writeRun(path, 'P1', 'RUN-1', {
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    state: 'running',
    workflow_plan: {
      current_step: 'S2',
      steps: [
        {
          step_id: 'S1',
          kind: 'first-design',
          dag: 'first-design',
          enabled: true,
          reason: 'no baseline',
          status: 'completed',
        },
        {
          step_id: 'S2',
          kind: 'automation',
          dag: 'automation',
          enabled: true,
          reason: 'automation=full',
          status: 'pending',
        },
      ],
    },
  });

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [],
    root: join(path, '.atd'),
    automation: 'full',
  });

  assert.equal(plan.intent, 'resume');
  assert.equal(plan.current_step, 'S2');
  assert.equal(plan.detected.existing_run, 'RUN-1');
  assert.deepEqual(kinds(plan), ['first-design', 'automation']);
  assert.equal(plan.steps[0]?.status, 'completed');
  assert.equal(plan.steps[1]?.status, 'pending');
  assert.equal(plan.confirmation.required, false);
});

test('legacy run without workflow_plan resumes from run.json.dag', async (t) => {
  const { path } = await tempDir(t);
  await writeRun(path, 'P1', 'RUN-2', {
    run_id: 'RUN-2',
    project_id: 'P1',
    dag: 'change',
    state: 'running',
  });

  const plan = planWorkflow({ projectId: 'P1', docs: [], root: join(path, '.atd') });

  assert.equal(plan.intent, 'resume');
  assert.equal(plan.current_step, 'change');
  assert.deepEqual(kinds(plan), ['change']);
  assert.equal(plan.steps[0]?.status, 'running');
  assert.equal(plan.confirmation.required, false);
});

/* ------------------------------------------------------------------ */
/* plan_id 确定性                                                      */
/* ------------------------------------------------------------------ */

test('plan_id is deterministic and changes with the document inputs', async (t) => {
  const { path } = await tempDir(t);
  const docA = await writeDoc(path, 'a.md', '# a\n');
  const docB = await writeDoc(path, 'b.md', '# b\n');
  const root = join(path, '.atd');

  const first = planWorkflow({ projectId: 'P1', docs: [docA], root });
  const second = planWorkflow({ projectId: 'P1', docs: [docA], root });
  const different = planWorkflow({ projectId: 'P1', docs: [docB], root });

  assert.equal(first.plan_id, second.plan_id);
  assert.notEqual(first.plan_id, different.plan_id);
  assert.match(first.plan_id, /^PLAN-[a-f0-9]{12}$/);
  assert.equal(first.artifact_id, first.plan_id);
});

/* ------------------------------------------------------------------ */
/* Schema 校验                                                         */
/* ------------------------------------------------------------------ */

test('plans validate against workflow-plan-ir.schema.json', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');
  const root = join(path, '.atd');

  const firstDesign = planWorkflow({ projectId: 'P1', docs: [doc], root, automation: 'full' });
  assert.deepEqual(
    validateArtifact(firstDesign, join(SCHEMAS, 'workflow-plan-ir.schema.json'), SCHEMAS),
    [],
  );

  await writeBaseline(path, 'P1', 'BL-1', [baselineDocument(doc, '# v1\n')]);
  const unchanged = planWorkflow({ projectId: 'P1', docs: [doc], root, automation: 'off' });
  assert.equal(unchanged.intent, 'noop');
  assert.deepEqual(
    validateArtifact(unchanged, join(SCHEMAS, 'workflow-plan-ir.schema.json'), SCHEMAS),
    [],
  );

  await writeRun(path, 'P1', 'RUN-1', {
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    state: 'running',
    workflow_plan: {
      current_step: 'S1',
      steps: [
        {
          step_id: 'S1',
          kind: 'first-design',
          dag: 'first-design',
          enabled: true,
          reason: 'no baseline',
          status: 'running',
        },
      ],
    },
  });
  const resumed = planWorkflow({ projectId: 'P1', docs: [doc], root });
  assert.equal(resumed.intent, 'resume');
  assert.deepEqual(
    validateArtifact(resumed, join(SCHEMAS, 'workflow-plan-ir.schema.json'), SCHEMAS),
    [],
  );
});

/* ------------------------------------------------------------------ */
/* 歧义                                                                */
/* ------------------------------------------------------------------ */

test('baseline without a document manifest is ambiguous and requires confirmation', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');
  const baselineDir = await writeBaseline(path, 'P1', 'BL-1', []);
  // 删除 documents 字段，模拟 publish_baseline 目前不写文档清单的真实布局。
  await writeFile(
    join(baselineDir, 'manifest.json'),
    JSON.stringify({ baseline_id: 'BL-1', files: [] }, null, 2) + '\n',
    'utf8',
  );

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'off',
  });

  assert.equal(plan.intent, 'change');
  assert.deepEqual(kinds(plan), ['change']);
  assert.ok(plan.detected.doc_changes.includes('baseline_has_no_doc_manifest'));
  assert.match(plan.steps[0]?.reason ?? '', /ambiguous/);
  assert.equal(plan.confirmation.required, true);
});

test('publish_baseline output resolves documents from source_run inputs manifest', async (t) => {
  const { path } = await tempDir(t);
  const root = join(path, '.atd');
  const doc = await writeDoc(path, 'prd.md', '# v1\n');

  // 模拟 publish_baseline 的真实输出：manifest.json 只有 source_run + files[]，
  // 没有 documents[]，且 publish_baseline 不复制 inputs/。
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-SRC');
  await mkdir(join(runDir, 'inputs'), { recursive: true });
  await writeFile(
    join(runDir, 'inputs', 'manifest.json'),
    JSON.stringify(
      {
        run_id: 'RUN-SRC',
        project_id: 'P1',
        documents: [
          { path: doc, name: basename(doc), size: 5, sha256: sha256Text('# v1\n') },
        ],
        created_at: '2026-12-05T00:00:00Z',
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const baselineDir = join(root, 'projects', 'P1', 'baselines', 'BL-REAL');
  await mkdir(baselineDir, { recursive: true });
  await writeFile(
    join(baselineDir, 'manifest.json'),
    JSON.stringify(
      {
        baseline_id: 'BL-REAL',
        source_run: runDir,
        created_at: '2026-12-05T00:00:00Z',
        files: [],
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  // 未变化：full → automation，off → noop。
  const unchangedFull = planWorkflow({ projectId: 'P1', docs: [doc], root, automation: 'full' });
  assert.equal(unchangedFull.intent, 'automation');
  assert.deepEqual(kinds(unchangedFull), ['automation']);
  assert.deepEqual(unchangedFull.detected.doc_changes, []);

  const unchangedOff = planWorkflow({ projectId: 'P1', docs: [doc], root, automation: 'off' });
  assert.equal(unchangedOff.intent, 'noop');
  assert.deepEqual(unchangedOff.steps, []);

  // 文档变化 → change。
  await writeFile(doc, '# v2\n', 'utf8');
  const changed = planWorkflow({ projectId: 'P1', docs: [doc], root, automation: 'off' });
  assert.equal(changed.intent, 'change');
  assert.deepEqual(kinds(changed), ['change']);
  assert.deepEqual(changed.detected.doc_changes, [doc]);
});

test('source_run without a readable inputs manifest stays ambiguous', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');

  const baselineDir = join(path, '.atd', 'projects', 'P1', 'baselines', 'BL-BROKEN');
  await mkdir(baselineDir, { recursive: true });
  await writeFile(
    join(baselineDir, 'manifest.json'),
    JSON.stringify(
      {
        baseline_id: 'BL-BROKEN',
        source_run: join(path, '.atd', 'projects', 'P1', 'runs', 'RUN-MISSING'),
        created_at: '2026-12-05T00:00:00Z',
        files: [],
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [doc],
    root: join(path, '.atd'),
    automation: 'off',
  });

  assert.equal(plan.intent, 'change');
  assert.ok(plan.detected.doc_changes.includes('baseline_has_no_doc_manifest'));
  assert.equal(plan.confirmation.required, true);
});

test('explicit design/change without documents is ambiguous', async (t) => {
  const { path } = await tempDir(t);
  const doc = await writeDoc(path, 'prd.md', '# v1\n');
  await writeBaseline(path, 'P1', 'BL-1', [baselineDocument(doc, '# v1\n')]);

  const plan = planWorkflow({
    projectId: 'P1',
    docs: [],
    root: join(path, '.atd'),
    intent: 'change',
  });

  assert.equal(plan.intent, 'change');
  assert.deepEqual(kinds(plan), ['change']);
  assert.match(plan.steps[0]?.reason ?? '', /no documents provided/);
  assert.equal(plan.confirmation.required, true);
});
