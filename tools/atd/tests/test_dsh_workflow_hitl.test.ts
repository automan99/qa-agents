import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { loadJson, utcNow, writeJsonAtomic } from '../common.js';
import { submitReview } from '../hitl.js';
import { initRun } from '../init_run.js';
import { recordGate, updatePhase } from '../run_state.js';
import { repoPath, tempDir } from './helpers.js';

// @ts-expect-error workflow.js 是纯 JS，没有随附类型声明；运行时由 Node ESM 直接加载。
// prettier-ignore
import { runChangeWorkflow, runDesignWorkflow, resumeChangeWorkflow, resumeDesignWorkflow } from '../../../packaging/dsh/lib/workflow.js';

/* ------------------------------------------------------------------ */
/* 段脚本内容                                                          */
/* ------------------------------------------------------------------ */

function readWorkflow(name: string): string {
  return readFileSync(
    repoPath('packaging', 'dsh', 'workflows', name),
    'utf8',
  );
}

test('design segments stop after enabled HITL gates', () => {
  const seg1 = readWorkflow('design-seg1.workflow.js');
  assert.ok(seg1.includes("phase('A1 需求分析')"));
  assert.ok(seg1.includes('open-review --stage requirement --phase A1'));

  const seg2 = readWorkflow('design-seg2.workflow.js');
  assert.ok(seg2.includes('open-review --stage strategy --phase A3'));

  const seg3 = readWorkflow('design-seg3.workflow.js');
  assert.ok(seg3.includes('open-review --stage test_points --phase A5'));

  const seg4 = readWorkflow('design-seg4.workflow.js');
  assert.ok(seg4.includes('open-review --stage cases --phase A8'));
  assert.ok(seg4.includes('stop_before_a8'));

  const seg5 = readWorkflow('design-seg5.workflow.js');
  assert.ok(seg5.includes("phase('A9 文档装配')"));
  assert.ok(seg5.includes('atd_check_gate G5'));
  assert.ok(!seg5.includes('open-review'));

  const workflow = readFileSync(
    repoPath('packaging', 'dsh', 'lib', 'workflow.js'),
    'utf8',
  );
  assert.ok(workflow.includes('atd_resume_design_workflow'));
  assert.ok(workflow.includes("status: 'awaiting_review'"));
  assert.ok(workflow.includes('review_pending'));
  assert.ok(workflow.includes("'A5.5'") || workflow.includes('A5.5'));
});

test('change segments stop only at C-G1 and C-G4', () => {
  const seg1 = readWorkflow('change-seg1.workflow.js');
  assert.ok(seg1.includes('C-G1'));
  assert.ok(seg1.includes('open-review --stage requirement --phase C2'));

  const seg2 = readWorkflow('change-seg2.workflow.js');
  assert.ok(seg2.includes('open-review --stage cases --phase C6'));
  assert.ok(seg2.includes('C-G4'));
  assert.ok(!seg2.includes('--stage test_points'));
  assert.ok(!seg2.includes('--stage strategy'));

  const seg3 = readWorkflow('change-seg3.workflow.js');
  assert.ok(seg3.includes("phase('C6B 文档渲染')"));
  assert.ok(seg3.includes("phase('C7 基线发布')"));

  const workflow = readFileSync(
    repoPath('packaging', 'dsh', 'lib', 'workflow.js'),
    'utf8',
  );
  assert.ok(workflow.includes('atd_resume_change_workflow'));
});

test('workflow tool registers resume tools', () => {
  const tool = readFileSync(
    repoPath('packaging', 'dsh', 'workflow-tool.js'),
    'utf8',
  );
  assert.ok(tool.includes('atd_resume_design_workflow'));
  assert.ok(tool.includes('atd_resume_change_workflow'));
  assert.ok(tool.includes('awaiting_review'));
  assert.ok(tool.includes('review_pending'));
});

test('design S2/S3 leave HITL phases to open-review and resume', () => {
  // HITL 触发阶段不能在评审前被 update-phase 置为 passed；check-gate 在
  // 启用评审时只会记录门禁，open-review 置 awaiting_review，resume 再置 passed。
  for (const [file, phase] of [
    ['design-seg2.workflow.js', 'A3'],
    ['design-seg3.workflow.js', 'A5'],
  ] as const) {
    const text = readWorkflow(file);
    const beforeReview = new RegExp(
      `atd_update_phase[^\\n]*\\b${phase}\\b[^\\n]*\\bpassed\\b`,
    );
    assert.ok(
      !beforeReview.test(text),
      `${file} must not call atd_update_phase ${phase} passed before review`,
    );
  }
  // 与 seg1/seg4 保持一致：它们的 HITL 阶段也没有显式 passed 指令。
  assert.ok(
    !/atd_update_phase[^\n]*\bA1\b[^\n]*\bpassed\b/.test(
      readWorkflow('design-seg1.workflow.js'),
    ),
  );
  assert.ok(
    !/atd_update_phase[^\n]*\bA8\b[^\n]*\bpassed\b/.test(
      readWorkflow('design-seg4.workflow.js'),
    ),
  );
});

test('legacy design.workflow.js leaves HITL phases to open-review and resume', () => {
  const legacy = readWorkflow('design.workflow.js');
  // 该文件不再被 lib/workflow.js 加载；脚本里必须写明这一点。
  assert.ok(legacy.includes('LEGACY-COMPAT'));
  assert.ok(legacy.includes('不再加载'));
  for (const phase of ['A3', 'A5']) {
    const beforeReview = new RegExp(
      `atd_update_phase[^\\n]*\\b${phase}\\b[^\\n]*\\bpassed\\b`,
    );
    assert.ok(
      !beforeReview.test(legacy),
      `legacy design.workflow.js must not call atd_update_phase ${phase} passed before review`,
    );
  }
});

test('workflow uses a locked atomic write for awaiting_review phases', () => {
  const text = readFileSync(
    repoPath('packaging', 'dsh', 'lib', 'workflow.js'),
    'utf8',
  );
  const start = text.indexOf('function markPhaseAwaiting');
  assert.ok(start >= 0, 'markPhaseAwaiting must exist');
  const end = text.indexOf('\n}', start);
  const body = text.slice(start, end);
  assert.ok(body.includes('withRunLock('), 'must hold the run lock');
  assert.ok(body.includes('writeJsonAtomic('), 'must write atomically');
  assert.ok(
    !/writeFileSync\s*\(/.test(body),
    'must not write run.json directly',
  );
  assert.ok(text.includes("openSync(lockPath, 'wx'"));
  assert.ok(text.includes('renameSync(temp, file)'));
});

/* ------------------------------------------------------------------ */
/* 运行时行为                                                          */
/* ------------------------------------------------------------------ */

interface FakeStart {
  script: string;
  meta: Record<string, unknown>;
  args: Record<string, any>;
}

interface FakeEngine {
  ctx: { workflowEngine: { start: (input: FakeStart) => unknown } };
  started: string[];
}

function writeRequirementArtifacts(runDir: string): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'requirement-ir.json'), {
    artifact_type: 'requirement_ir',
    requirements: [{ id: 'R-1', text: 'a' }],
  });
  writeJsonAtomic(join(runDir, 'artifacts', 'business-rule-ir.json'), {
    artifact_type: 'business_rule_ir',
    rules: [{ id: 'BR-1' }],
  });
}

function writeTestCases(runDir: string): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'test-case-ir.json'), {
    artifact_type: 'test_case_ir',
    schema_version: '2.0',
    test_cases: [{ case_id: 'TC-001', title: 'A' }],
  });
}

function writeChangeIr(runDir: string): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'change-ir.json'), {
    artifact_type: 'change_ir',
    changes: [],
  });
}

/** 模拟每段 workflow 执行后的磁盘结果。 */
function simulateSegment(runDir: string, segment: string): void {
  switch (segment) {
    case 'design-seg1':
      writeRequirementArtifacts(runDir);
      recordGate(runDir, 'G1', 'pass');
      updatePhase(runDir, 'A1', 'passed');
      break;
    case 'design-seg2':
      updatePhase(runDir, 'A2', 'passed');
      updatePhase(runDir, 'A3', 'passed');
      recordGate(runDir, 'G2', 'pass');
      break;
    case 'design-seg3':
      updatePhase(runDir, 'A4', 'passed');
      updatePhase(runDir, 'A5', 'passed');
      recordGate(runDir, 'G3', 'pass');
      break;
    case 'design-seg4':
      updatePhase(runDir, 'A6', 'passed');
      updatePhase(runDir, 'A7', 'passed');
      writeTestCases(runDir);
      recordGate(runDir, 'G4', 'pass');
      updatePhase(runDir, 'A8', 'passed');
      break;
    case 'design-seg5':
      updatePhase(runDir, 'A9', 'passed');
      recordGate(runDir, 'G5', 'pass');
      break;
    case 'change-seg1':
      writeChangeIr(runDir);
      updatePhase(runDir, 'C1', 'passed');
      updatePhase(runDir, 'C2', 'passed');
      recordGate(runDir, 'C-G1', 'pass');
      break;
    case 'change-seg2':
      updatePhase(runDir, 'C3', 'passed');
      updatePhase(runDir, 'C4', 'passed');
      updatePhase(runDir, 'C5', 'passed');
      updatePhase(runDir, 'C6', 'passed');
      writeTestCases(runDir);
      recordGate(runDir, 'C-G4', 'pass');
      break;
    case 'change-seg3':
      updatePhase(runDir, 'C6B', 'passed');
      updatePhase(runDir, 'C7', 'passed');
      break;
    default:
      throw new Error(`unknown segment ${segment}`);
  }
}

function fakeEngine(
  simulate: (runDir: string, segment: string, args: Record<string, any>) => string | null = (
    runDir,
    segment,
  ) => {
    simulateSegment(runDir, segment);
    return null;
  },
): FakeEngine {
  const started: string[] = [];
  return {
    started,
    ctx: {
      workflowEngine: {
        start(input: FakeStart) {
          const segment = String(input.args.segment);
          started.push(segment);
          const early = simulate(
            String(input.args.run_dir),
            segment,
            input.args,
          );
          return {
            id: `wf-${segment}`,
            result: Promise.resolve({
              stopReason: 'completed',
              error: null,
              value: early ? { status: early } : { status: 'completed' },
              agentsStarted: 1,
            }),
            dispose: async () => {},
          };
        },
      },
    },
  };
}

const exec = { agent: {}, signal: undefined } as any;

async function designRun(
  t: { after: (fn: () => void) => void },
  hitl: Record<string, boolean>,
): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc], 'first-design');
  const run = loadJson(join(runDir, 'run.json'));
  (run as any).hitl = {
    ...hitl,
    source: 'project',
    config_version: 1,
    snapshot_at: utcNow(),
  };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}

async function changeRun(
  t: { after: (fn: () => void) => void },
  hitl: Record<string, boolean>,
): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc], 'change');
  const run = loadJson(join(runDir, 'run.json'));
  (run as any).hitl = {
    ...hitl,
    source: 'project',
    config_version: 1,
    snapshot_at: utcNow(),
  };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}

function phaseStatus(runDir: string, phase: string): string | undefined {
  return ((loadJson(join(runDir, 'run.json')) as any).phases?.[phase]?.status) as
    | string
    | undefined;
}

const DISABLED = {
  requirement: false,
  strategy: false,
  test_points: false,
  cases: false,
};
const CHANGE_ARGS = {
  baseline_dir: '/tmp/baseline',
  new_baseline_dir: '/tmp/new-baseline',
  old_doc: '/tmp/old.md',
  new_doc: '/tmp/new.md',
  document_id: 'DOC-1',
  old_version: '1.0',
  new_version: '2.0',
};

test('design run stops at an enabled requirement gate and resume continues', async (t) => {
  const runDir = await designRun(t, { ...DISABLED, requirement: true });
  const engine = fakeEngine();

  const first = await runDesignWorkflow(engine.ctx, exec, { run_dir: runDir });
  assert.equal(first.status, 'awaiting_review');
  assert.equal(first.stage, 'requirement');
  assert.equal(first.phase, 'A1');
  assert.equal(first.next_segment, 'seg2');
  assert.ok(first.review_id);
  assert.deepEqual(engine.started, ['design-seg1']);
  assert.equal(phaseStatus(runDir, 'A1'), 'awaiting_review');

  const again = await runDesignWorkflow(engine.ctx, exec, { run_dir: runDir });
  assert.equal(again.status, 'review_pending');
  assert.deepEqual(engine.started, ['design-seg1']);

  submitReview(runDir, first.review_id, { by: 'tester', noNotify: true });

  const resumed = await resumeDesignWorkflow(engine.ctx, exec, {
    run_dir: runDir,
    segment: 'seg1',
  });
  assert.equal(resumed.status, 'completed');
  assert.deepEqual(engine.started, [
    'design-seg1',
    'design-seg2',
    'design-seg3',
    'design-seg4',
    'design-seg5',
  ]);
  assert.equal(phaseStatus(runDir, 'A1'), 'passed');

  // 重复调用 resume 不应重跑已完成的段。
  const repeated = await resumeDesignWorkflow(engine.ctx, exec, {
    run_dir: runDir,
    segment: 'seg1',
  });
  assert.equal(repeated.status, 'completed');
  assert.deepEqual(engine.started, [
    'design-seg1',
    'design-seg2',
    'design-seg3',
    'design-seg4',
    'design-seg5',
  ]);
});

test('design run starts at the first unfinished segment', async (t) => {
  const runDir = await designRun(t, { ...DISABLED });
  recordGate(runDir, 'G1', 'pass');
  updatePhase(runDir, 'A1', 'passed');
  const engine = fakeEngine();

  const result = await runDesignWorkflow(engine.ctx, exec, { run_dir: runDir });
  assert.equal(result.status, 'completed');
  assert.deepEqual(engine.started, [
    'design-seg2',
    'design-seg3',
    'design-seg4',
    'design-seg5',
  ]);
});

test('design resume returns review_pending while the review is still open', async (t) => {
  const runDir = await designRun(t, { ...DISABLED, requirement: true });
  const engine = fakeEngine();
  const first = await runDesignWorkflow(engine.ctx, exec, { run_dir: runDir });

  const resumed = await resumeDesignWorkflow(engine.ctx, exec, {
    run_dir: runDir,
    segment: 'seg1',
  });
  assert.equal(resumed.status, 'review_pending');
  assert.equal(resumed.review_id, first.review_id);
  assert.deepEqual(engine.started, ['design-seg1']);
});

test('change run stops only at an enabled cases gate and resume continues', async (t) => {
  const runDir = await changeRun(t, { ...DISABLED, cases: true });
  const engine = fakeEngine();

  const first = await runChangeWorkflow(engine.ctx, exec, {
    run_dir: runDir,
    ...CHANGE_ARGS,
  });
  assert.equal(first.status, 'awaiting_review');
  assert.equal(first.stage, 'cases');
  assert.equal(first.phase, 'C6');
  assert.equal(first.next_segment, 'seg3');
  assert.deepEqual(engine.started, ['change-seg1', 'change-seg2']);

  submitReview(runDir, first.review_id, { by: 'tester', noNotify: true });

  const resumed = await resumeChangeWorkflow(engine.ctx, exec, {
    run_dir: runDir,
    segment: 'seg2',
  });
  assert.equal(resumed.status, 'completed');
  assert.deepEqual(engine.started, [
    'change-seg1',
    'change-seg2',
    'change-seg3',
  ]);
});

test('change run stops at an enabled requirement gate', async (t) => {
  const runDir = await changeRun(t, { ...DISABLED, requirement: true });
  const engine = fakeEngine();

  const first = await runChangeWorkflow(engine.ctx, exec, {
    run_dir: runDir,
    ...CHANGE_ARGS,
  });
  assert.equal(first.status, 'awaiting_review');
  assert.equal(first.stage, 'requirement');
  assert.equal(first.phase, 'C2');
  assert.equal(first.next_segment, 'seg2');
  assert.deepEqual(engine.started, ['change-seg1']);
});

test('design seg4 stops before A8 when test points become stale', async (t) => {
  // requirement/strategy 关闭，test_points 与 cases 启用：先把 A5 评审通过，
  // 再让 seg4 在 A8 前停下，检查 stale 并重开 A5 评审。
  const runDir = await designRun(t, {
    ...DISABLED,
    test_points: true,
    cases: true,
  });
  // 准备已通过的 A5 评审。
  writeJsonAtomic(join(runDir, 'artifacts', 'test-point-ir.json'), {
    artifact_type: 'test_point_ir',
    test_points: [{ id: 'TP-1' }],
  });
  recordGate(runDir, 'G3', 'pass');
  updatePhase(runDir, 'A4', 'passed');
  updatePhase(runDir, 'A5', 'passed');
  updatePhase(runDir, 'A6', 'passed');
  updatePhase(runDir, 'A7', 'passed');
  const { openReview } = await import('../hitl.js');
  const a5 = openReview(runDir, { stage: 'test_points' }).review;
  submitReview(runDir, a5.review_id, { by: 'tester', noNotify: true });
  // resume 工具在评审通过后会把这个阶段置为 passed。
  updatePhase(runDir, 'A5', 'passed');

  const engine = fakeEngine((dir, segment, args) => {
    if (segment === 'design-seg4' && args.start_phase !== 'A8') {
      // A7.5 改了测试点产物，使 A5 评审 stale。
      writeJsonAtomic(join(dir, 'artifacts', 'test-point-ir.json'), {
        artifact_type: 'test_point_ir',
        test_points: [{ id: 'TP-1', note: 'changed' }],
      });
      return 'stop_before_a8';
    }
    simulateSegment(dir, segment);
    return null;
  });

  const result = await runDesignWorkflow(engine.ctx, exec, {
    run_dir: runDir,
    start_segment: 'seg4',
  });
  assert.equal(result.status, 'awaiting_review');
  assert.equal(result.stage, 'test_points');
  assert.equal(result.phase, 'A5');
  assert.equal(result.next_segment, 'seg4');
  assert.equal(phaseStatus(runDir, 'A5'), 'awaiting_review');
});
