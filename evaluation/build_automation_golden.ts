/**
 * 构建自动化黄金参考（contract scope）。
 *
 * 该参考是**流水线契约**参考：assurance_scope=contract、mock-pytest 证据、
 * coverage verified=false、E-G5 assurance_open=true。它不是一次正式保障运行。
 *
 * 流程与 `automation-change.workflow.js` / 交付夹具一致：
 * derive → plan → scaffold → sync → validate → mock 执行 → E-G1..E-G3 →
 * coverage → review → E-G4 → E-G5 → seal。输出目录是自洽的 run 形态：
 * `run.json`、`artifacts/`、`gates/`、`workspace/code/` 与
 * `automation-baseline-manifest.json`。
 *
 * 为避免时间戳破坏可复现性，构建期间把全局 `Date` 固定到
 * `FIXED_NOW`；所有 content_hash / 文件哈希在两次构建之间保持一致。
 */
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sealAutomationBaseline } from '../tools/atd/automation_baseline.js';
import {
  automationCoverageContentHash,
  buildAutomationCoverage,
} from '../tools/atd/automation_coverage.js';
import {
  checkAutomationDesignGate,
  deriveAutomationDesign,
} from '../tools/atd/automation_design.js';
import { planAutomation } from '../tools/atd/automation_plan.js';
import {
  automationReviewInputHash,
  checkAutomationReviewGate,
} from '../tools/atd/automation_review.js';
import { scaffoldAutomation } from '../tools/atd/automation_scaffold.js';
import { checkAutomationPublishGate } from '../tools/atd/automation_publish_gate.js';
import { manifestContentHash } from '../tools/atd/code_sync.js';
import {
  checkAutomationCodeGate,
  validateCode,
} from '../tools/atd/code_validate.js';
import { syncAutomationCode } from '../tools/atd/code_sync.js';
import {
  isDict,
  loadJson,
  writeJsonAtomic,
} from '../tools/atd/common.js';
import {
  checkExecutionGate,
  executionReportContentHash,
  recordExecution,
} from '../tools/atd/execution_record.js';
import type { RawExecutionResult } from '../tools/atd/execution_types.js';
import { computeContentHash } from '../tools/atd/lifecycle.js';
import { recordGate } from '../tools/atd/run_state.js';

type Dict = Record<string, unknown>;

const PROJECT_ID = 'PROJ-AUTO-001';
const TASK_ID = 'TASK-AUTO-001';
const RUN_ID = 'RUN-AUTO-001';
const PROVIDER = 'mock-pytest';
const FIXED_NOW = '2026-12-05T00:00:00Z';
const BASELINE_MANIFEST_FILE = 'automation-baseline-manifest.json';

const FIXTURE_DIR = fileURLToPath(
  new URL('./golden-dataset/automation/fixture/', import.meta.url),
);

function asDictArray(value: unknown): Dict[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Dict =>
          typeof item === 'object' && item !== null && !Array.isArray(item),
      )
    : [];
}

/** 构建期间固定时钟，使 created_at/checked_at 与依赖它们的文件哈希可复现。 */
function withFixedClock<T>(fn: () => T): T {
  const RealDate = Date;
  const fixedMs = RealDate.parse(FIXED_NOW);
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) {
        super(fixedMs);
      } else if (typeof args[0] === 'number') {
        super(args[0]);
      } else {
        super(String(args[0]));
      }
    }
    static now(): number {
      return fixedMs;
    }
  }
  (globalThis as unknown as { Date: DateConstructor }).Date =
    FixedDate as unknown as DateConstructor;
  try {
    return fn();
  } finally {
    (globalThis as unknown as { Date: DateConstructor }).Date = RealDate;
  }
}

function requirePass(gate: string, result: { status: string; blockers: string[] }): void {
  if (result.status !== 'pass') {
    throw new Error(`${gate} 失败：${result.blockers.join('; ')}`);
  }
}

function writeGate(
  runDir: string,
  gate: string,
  result: { status: string; blockers: string[] },
): void {
  requirePass(gate, result);
  writeJsonAtomic(join(runDir, 'gates', `${gate}.json`), result);
  recordGate(runDir, gate, result.status);
}

function approveArtifact(path: string): Dict {
  const artifact = loadJson(path);
  artifact['status'] = 'approved';
  artifact['quality_status'] = 'passed';
  writeJsonAtomic(path, artifact);
  return artifact;
}

/** 状态变化后用产物所属模块的口径重算 content_hash。 */
function resealContentHash(
  path: string,
  recipe: (artifact: Dict) => string,
): void {
  const artifact = loadJson(path);
  artifact['content_hash'] = recipe(artifact);
  writeJsonAtomic(path, artifact);
}

/** contract scope 不声明正式保障：把 coverage 的 verified 归零并标注 open。 */
function normalizeContractCoverage(reportPath: string): void {
  const report = loadJson(reportPath);
  const obligations = asDictArray(report['obligations']);
  for (const obligation of obligations) {
    obligation['verified'] = false;
    if (obligation['disposition'] === 'covered') {
      obligation['disposition'] = 'pending';
    }
  }
  const summary = isDict(report['summary']) ? report['summary'] : {};
  summary['verified'] = 0;
  const byRisk = isDict(summary['by_risk']) ? summary['by_risk'] : {};
  for (const bucket of Object.values(byRisk)) {
    if (isDict(bucket)) bucket['verified'] = 0;
  }
  report['obligations'] = obligations;
  report['summary'] = summary;
  report['assurance_open'] = true;
  // 使用 coverage 模块自身的 content_hash 口径（含 status 等字段）。
  report['content_hash'] = automationCoverageContentHash(report);
  writeJsonAtomic(reportPath, report);
}

function reviewContentHash(report: Dict): string {
  // 评审报告是普通 artifact，使用与 lifecycle sealArtifact 一致的信封哈希口径。
  return computeContentHash(report);
}

function buildRun(runDir: string): Dict {
  const artifactsDir = join(runDir, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(join(runDir, 'gates'), { recursive: true });
  copyFileSync(
    join(FIXTURE_DIR, 'test-case-ir.json'),
    join(artifactsDir, 'test-case-ir.json'),
  );
  copyFileSync(
    join(FIXTURE_DIR, 'interface-ir.json'),
    join(artifactsDir, 'interface-ir.json'),
  );

  writeJsonAtomic(join(runDir, 'run.json'), {
    run_id: RUN_ID,
    project_id: PROJECT_ID,
    task_id: TASK_ID,
    dag: 'first-design',
    state: 'running',
    created_at: FIXED_NOW,
    assurance_scope: 'contract',
    capability_profile: {
      automation: {
        enabled: true,
        scope: 'full',
        scenes: ['common'],
        execution_adapter: PROVIDER,
        profile_source: 'init-run',
      },
    },
    phases: {},
    artifacts: [],
    gates: {},
  });

  /* 1. 设计 → 计划 → 骨架 → 同步 → 静态校验 ---------------------- */
  deriveAutomationDesign({ runDir, projectId: PROJECT_ID, taskId: TASK_ID });
  planAutomation({ runDir, projectId: PROJECT_ID, taskId: TASK_ID });
  scaffoldAutomation({ runDir, projectId: PROJECT_ID, taskId: TASK_ID });
  syncAutomationCode({ runDir });
  validateCode({ runDir });

  writeGate(runDir, 'E-G1', checkAutomationDesignGate(runDir));
  writeGate(runDir, 'E-G2', checkAutomationCodeGate(runDir));

  /* 2. mock 执行 + E-G3 ------------------------------------------ */
  const plan = loadJson(join(artifactsDir, 'automation-plan-ir.json'));
  const results: RawExecutionResult['results'] = asDictArray(plan['items']).map(
    (item) => ({
      case_id: String(item['case_id']),
      code_artifact: String(item['code_artifact']),
      status: 'passed',
      duration_ms: 1,
      failure_category: null,
      skip_reason: null,
      message: null,
      evidence: [],
      retry_of: null,
    }),
  );
  const raw: RawExecutionResult = {
    provider: PROVIDER,
    provider_version: '1.0.0',
    engine: 'pytest',
    engine_version: null,
    started_at: FIXED_NOW,
    finished_at: FIXED_NOW,
    results,
    artifacts: [],
    metadata: { mock: true },
  };
  recordExecution({ runDir, raw });
  writeGate(runDir, 'E-G3', checkExecutionGate(runDir, { allowMock: true }));

  /* 3. 覆盖台账（contract 归零）+ 评审报告 + E-G4 ---------------- */
  const coverage = buildAutomationCoverage({ runDir });
  normalizeContractCoverage(coverage.reportPath);

  // code-manifest / execution-report 的哈希含 status：先批准、再用各自
  // 模块口径重算，评审输入哈希绑定的是最终声明哈希。
  approveArtifact(join(artifactsDir, 'code-manifest.json'));
  resealContentHash(
    join(artifactsDir, 'code-manifest.json'),
    manifestContentHash,
  );
  approveArtifact(join(artifactsDir, 'execution-report-ir.json'));
  resealContentHash(
    join(artifactsDir, 'execution-report-ir.json'),
    executionReportContentHash,
  );

  const reviewInput = automationReviewInputHash(runDir);
  if (reviewInput.hash === null) {
    throw new Error(`评审输入缺失：${reviewInput.missing.join(', ')}`);
  }
  const review: Dict = {
    artifact_id: 'ARR-AUTO-001',
    artifact_type: 'automation_review_report',
    schema_version: '1.0',
    project_id: PROJECT_ID,
    task_id: TASK_ID,
    source_refs: [
      {
        artifact_type: 'automation_plan_ir',
        path: 'artifacts/automation-plan-ir.json',
      },
    ],
    created_by: 'automation-golden-builder',
    created_at: FIXED_NOW,
    version: 1,
    content_hash: '',
    status: 'draft',
    quality_status: 'pending',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: reviewInput.hash,
    findings: [],
    target_artifacts: asDictArray(plan['items'])
      .map((item) => item['code_artifact'])
      .filter((path): path is string => typeof path === 'string'),
    checked_at: FIXED_NOW,
  };
  review['content_hash'] = reviewContentHash(review);
  writeJsonAtomic(reviewInput.path, review);
  writeGate(runDir, 'E-G4', checkAutomationReviewGate(runDir));

  /* 4. 批准评审/覆盖产物并重算哈希 + E-G5（contract） ------------ */
  approveArtifact(join(artifactsDir, 'automation-review-report.json'));
  resealContentHash(
    join(artifactsDir, 'automation-review-report.json'),
    computeContentHash,
  );
  approveArtifact(join(artifactsDir, 'automation-coverage-ir.json'));
  resealContentHash(
    join(artifactsDir, 'automation-coverage-ir.json'),
    automationCoverageContentHash,
  );

  const eg5 = checkAutomationPublishGate({ runDir, gate: 'E-G5' });
  writeGate(runDir, 'E-G5', eg5);

  /* 5. 封存（full run：parent/change_set 为 null） --------------- */
  const baselineDir = join(runDir, '..', 'baseline');
  sealAutomationBaseline({ runDir, baselineDir });

  return {
    status: 'pass',
    assurance_scope: 'contract',
    assurance_open: eg5.assurance_open,
    baseline_dir: resolve(baselineDir),
  };
}

function copyReference(runDir: string, baselineDir: string, outRoot: string): void {
  rmSync(outRoot, { recursive: true, force: true });
  mkdirSync(outRoot, { recursive: true });
  copyFileSync(join(runDir, 'run.json'), join(outRoot, 'run.json'));
  cpSync(join(runDir, 'artifacts'), join(outRoot, 'artifacts'), {
    recursive: true,
  });
  cpSync(join(runDir, 'gates'), join(outRoot, 'gates'), { recursive: true });
  cpSync(join(runDir, 'workspace', 'code'), join(outRoot, 'workspace', 'code'), {
    recursive: true,
  });
  copyFileSync(
    join(baselineDir, BASELINE_MANIFEST_FILE),
    join(outRoot, BASELINE_MANIFEST_FILE),
  );
}

/**
 * 在 `outRoot` 生成 contract 黄金参考并返回摘要。
 * 内部使用临时 run 目录，生成完成后复制到 `outRoot`。
 */
export function buildAutomationGolden(outRoot: string): Record<string, unknown> {
  return withFixedClock(() => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'atd-automation-golden-'));
    try {
      const runDir = join(tempRoot, 'run');
      const summary = buildRun(runDir);
      const baselineDir = String(summary['baseline_dir']);
      copyReference(runDir, baselineDir, resolve(outRoot));
      return {
        out_root: resolve(outRoot),
        run_dir: resolve(outRoot),
        assurance_scope: 'contract',
        assurance_open: summary['assurance_open'],
        baseline_manifest: BASELINE_MANIFEST_FILE,
        gates: {
          'E-G1': 'pass',
          'E-G2': 'pass',
          'E-G3': 'pass',
          'E-G4': 'pass',
          'E-G5': 'pass',
        },
      };
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
}

function parseOut(argv: string[]): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--out') return argv[index + 1] ?? null;
  }
  return null;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const out = parseOut(process.argv.slice(2));
  if (out === null) {
    console.error('用法：node --import tsx evaluation/build_automation_golden.ts --out <dir>');
    process.exit(2);
  }
  const result = buildAutomationGolden(out);
  console.log(JSON.stringify(result, null, 2));
}
