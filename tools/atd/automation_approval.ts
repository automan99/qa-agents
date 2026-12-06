/**
 * 自动化产物的生产审批路径。
 *
 * 自动化产物（code-manifest、execution-report、automation-review-report、
 * automation-coverage）的 content_hash 由各自 owning 模块计算，不能复用设计
 * 产物通用的 `computeContentHash`。本模块按 phase 校验对应门禁后，用 owning
 * 口径迁移到 `approved`：
 *
 * - pre-review：code-manifest（E-G2 / E-C-G2）与 execution-report
 *   （E-G3 / E-C-G3），必须在写评审报告之前执行，使评审绑定的输入哈希稳定。
 * - post-review：automation-review-report 与 automation-coverage
 *   （E-G4 / E-C-G4），必须在 E-G4 之后、E-G5/E-C-G5 之前执行。
 *
 * 任一 blocker 存在时不写任何产物（fail closed），由 CLI 以非零退出码报告。
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { AutomationProfile } from './automation_profile.js';
import { isDict, loadJson, utcNow, writeJsonAtomic } from './common.js';
import {
  automationArtifactHash,
  recordLedgerEntry,
  transitionAutomationArtifact as transition,
} from './lifecycle.js';
import type { AutomationArtifactKind } from './lifecycle.js';
import { runLock } from './locking.js';

export {
  automationArtifactHash,
  transitionAutomationArtifact,
} from './lifecycle.js';
export type { AutomationArtifactKind } from './lifecycle.js';

type Dict = Record<string, unknown>;

export type ApprovalPhase = 'pre-review' | 'post-review' | 'all';

export interface ApproveAutomationArtifactsOptions {
  runDir: string;
  profile: AutomationProfile;
  phases?: ApprovalPhase;
}

export interface ApproveAutomationArtifactsResult {
  approved: string[];
  blockers: string[];
}

interface ArtifactSpec {
  kind: AutomationArtifactKind;
  file: string;
  /** 门禁尾部编号：pre-review 用 2/3，post-review 用 4。 */
  gateSuffix: '2' | '3' | '4';
}

const PRE_REVIEW: ArtifactSpec[] = [
  { kind: 'code_manifest', file: 'code-manifest.json', gateSuffix: '2' },
  {
    kind: 'execution_report',
    file: 'execution-report-ir.json',
    gateSuffix: '3',
  },
];

const POST_REVIEW: ArtifactSpec[] = [
  {
    kind: 'automation_review_report',
    file: 'automation-review-report.json',
    gateSuffix: '4',
  },
  {
    kind: 'automation_coverage',
    file: 'automation-coverage-ir.json',
    gateSuffix: '4',
  },
];

function selectedSpecs(phases: ApprovalPhase): ArtifactSpec[] {
  if (phases === 'pre-review') return PRE_REVIEW;
  if (phases === 'post-review') return POST_REVIEW;
  return [...PRE_REVIEW, ...POST_REVIEW];
}

/**
 * 门禁通过判定：以 `gates/<gate>.json` 产物为准（它记录 input_hash 等证据），
 * 只有门禁产物缺失时才回退 `run.json.gates`。
 *
 * 先看 run.json 会让“门禁产物已失败、run.json 仍是旧 pass”的运行被批准，
 * 因此产物存在时无论 status 如何都不再回退。
 */
function gatePassed(runDir: string, run: Dict, gate: string): boolean {
  const path = join(runDir, 'gates', `${gate}.json`);
  if (existsSync(path)) {
    try {
      return loadJson(path)['status'] === 'pass';
    } catch {
      return false;
    }
  }
  const gates = run['gates'];
  return isDict(gates) && gates[gate] === 'pass';
}

function readRun(runDir: string): Dict | null {
  const path = join(runDir, 'run.json');
  if (!existsSync(path)) return null;
  try {
    return loadJson(path);
  } catch {
    return null;
  }
}

/**
 * 按 phase 批准自动化产物；门禁、哈希或产物缺失时返回 blockers 且不写任何
 * 产物。结果不抛异常，便于 CLI/工作流统一报告。
 */
export function approveAutomationArtifacts(
  options: ApproveAutomationArtifactsOptions,
): ApproveAutomationArtifactsResult {
  const runDir = resolve(options.runDir);
  const phases = options.phases ?? 'all';
  const specs = selectedSpecs(phases);

  return runLock(runDir, () => {
    const blockers: string[] = [];
    const approved: string[] = [];

    if (!options.profile.enabled || options.profile.scope === 'off') {
      return { approved, blockers: ['automation_not_enabled'] };
    }
    const prefix = options.profile.scope === 'incremental' ? 'E-C-G' : 'E-G';

    const run = readRun(runDir);
    if (run === null) {
      return { approved, blockers: ['missing_run_json'] };
    }

    const pending: Array<{ spec: ArtifactSpec; path: string; artifact: Dict }> = [];
    for (const spec of specs) {
      const gate = `${prefix}${spec.gateSuffix}`;
      const path = join(runDir, 'artifacts', spec.file);
      if (!existsSync(path)) {
        blockers.push(`missing_artifact: ${spec.file}`);
        continue;
      }
      let artifact: Dict;
      try {
        artifact = loadJson(path);
      } catch {
        blockers.push(`invalid_artifact: ${spec.file}`);
        continue;
      }
      const expected = automationArtifactHash(spec.kind, artifact);
      if (artifact['content_hash'] !== expected) {
        blockers.push(`content_hash_mismatch: ${spec.file}`);
        continue;
      }
      if (!gatePassed(runDir, run, gate)) {
        blockers.push(`gate_not_pass: ${gate}`);
        continue;
      }
      pending.push({ spec, path, artifact });
    }

    // fail closed：任何 blocker 都不写，避免半批批准。
    if (blockers.length > 0) return { approved, blockers };

    for (const entry of pending) {
      const updated = transition(
        entry.artifact,
        entry.spec.kind,
        'approved',
        'passed',
      );
      writeJsonAtomic(entry.path, updated);
      // 与通用生命周期一样登记 run.json 台账；否则 verify-lifecycle 会因
      // approved 产物缺少生命周期记录而误报。
      recordLedgerEntry(run, updated, `artifacts/${entry.spec.file}`);
      approved.push(entry.spec.file);
    }
    if (pending.length > 0) {
      run['updated_at'] = utcNow();
      writeJsonAtomic(join(runDir, 'run.json'), run);
    }
    return { approved, blockers };
  });
}
