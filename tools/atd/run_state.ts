/** 持久化运行阶段与门禁状态。 */
import { join } from 'node:path';

import { isDict, loadJson, utcNow, writeJsonAtomic } from './common.js';

type JsonObject = Record<string, unknown>;

const DESIGN_GATES = ['G1', 'G2', 'G3', 'G4', 'G5'];
const CHANGE_GATES = ['C-G1', 'C-G4'];
const AUTOMATION_GATES = ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5'];
const AUTOMATION_CHANGE_GATES = [
  'E-C-G1',
  'E-C-G2',
  'E-C-G3',
  'E-C-G4',
  'E-C-G5',
];

const TERMINAL_PHASE_STATUSES = new Set(['passed', 'skipped']);
const PASSED_GATE_STATUSES = new Set(['pass', 'passed']);

function loadRun(runDir: string): JsonObject {
  return loadJson(join(runDir, 'run.json'));
}

function saveRun(runDir: string, run: JsonObject): void {
  run['updated_at'] = utcNow();
  writeJsonAtomic(join(runDir, 'run.json'), run);
}

/**
 * 判定一个运行需要哪些门禁全部通过才算完成。
 *
 * - `first-design` 只在设计阶段实际存在时才要求 G1–G5；纯自动化运行
 *   （`dag: first-design` 但 `phases` 为空）不适用。
 * - `automation` 能力剖面启用时，按 scope 追加 E-G* 或 E-C-G*。
 */
export function expectedGates(run: JsonObject): string[] {
  const gates = isDict(run['gates']) ? run['gates'] : {};
  const phases = isDict(run['phases']) ? run['phases'] : {};
  const phaseIds = Object.keys(phases);
  const dag = typeof run['dag'] === 'string' ? run['dag'] : '';
  const expected: string[] = [];

  if (dag === 'change') {
    expected.push(...CHANGE_GATES);
  } else if (dag === 'first-design') {
    const designRan =
      phaseIds.some((id) => id.startsWith('A')) ||
      DESIGN_GATES.some((gate) => gate in gates);
    if (designRan) expected.push(...DESIGN_GATES);
  } else if (dag === 'automation') {
    expected.push(...AUTOMATION_GATES);
  } else if (dag === 'automation-change') {
    expected.push(...AUTOMATION_CHANGE_GATES);
  }

  const profile = run['capability_profile'];
  const automation =
    isDict(profile) && isDict(profile['automation'])
      ? profile['automation']
      : null;
  if (automation !== null && automation['enabled'] === true) {
    expected.push(
      ...(automation['scope'] === 'incremental'
        ? AUTOMATION_CHANGE_GATES
        : AUTOMATION_GATES),
    );
  }
  return [...new Set(expected)];
}

export interface CompletionEvaluation {
  complete: boolean;
  blockers: string[];
}

/** 只读判定：所有阶段终态、所有预期门禁均已通过。 */
export function evaluateCompletion(run: JsonObject): CompletionEvaluation {
  const blockers: string[] = [];
  const state = typeof run['state'] === 'string' ? run['state'] : '';
  if (state !== 'running') {
    return { complete: false, blockers: [`运行状态已是 ${state || '空'}`] };
  }

  const phases = isDict(run['phases']) ? run['phases'] : {};
  for (const [phase, info] of Object.entries(phases)) {
    const status =
      isDict(info) && typeof info['status'] === 'string' ? info['status'] : '';
    if (!TERMINAL_PHASE_STATUSES.has(status)) {
      blockers.push(`阶段 ${phase} 未结束（${status || '未知'}）`);
    }
  }

  const gates = isDict(run['gates']) ? run['gates'] : {};
  const expected = expectedGates(run);
  if (expected.length === 0) blockers.push('没有可判定的门禁');
  for (const gate of expected) {
    if (!(gate in gates)) {
      blockers.push(`门禁 ${gate} 未记录`);
      continue;
    }
    const status = typeof gates[gate] === 'string' ? gates[gate] : '';
    if (!PASSED_GATE_STATUSES.has(status)) {
      blockers.push(`门禁 ${gate} 未通过（${status || '未知'}）`);
    }
  }

  return { complete: blockers.length === 0, blockers };
}

/** 满足完成条件时把运行状态推进到 completed；返回是否发生变更。 */
function applyCompletion(run: JsonObject): boolean {
  if (!evaluateCompletion(run).complete) return false;
  run['state'] = 'completed';
  return true;
}

export interface CompleteRunResult {
  state: string;
  changed: boolean;
  blockers: string[];
}

/**
 * 幂等地按阶段与门禁判定完成态。
 *
 * 适用于已经跑完、但历史版本没有落完成态的运行（回填），也供流程收尾显式调用。
 */
export function completeRun(runDir: string): CompleteRunResult {
  const run = loadRun(runDir);
  const before = typeof run['state'] === 'string' ? run['state'] : '';
  if (before === 'completed') {
    return { state: 'completed', changed: false, blockers: [] };
  }
  const evaluation = evaluateCompletion(run);
  if (!evaluation.complete) {
    return { state: before, changed: false, blockers: evaluation.blockers };
  }
  run['state'] = 'completed';
  saveRun(runDir, run);
  return { state: 'completed', changed: true, blockers: [] };
}

export function updatePhase(runDir: string, phase: string, status: string): JsonObject {
  const run = loadRun(runDir);
  const phases = (run['phases'] ??= {}) as JsonObject;
  const current = phases[phase];
  const info: JsonObject = {
    ...(typeof current === 'object' && current !== null && !Array.isArray(current)
      ? (current as JsonObject)
      : {}),
    status,
  };
  if (status === 'running') {
    if (!('started_at' in info)) info['started_at'] = utcNow();
  } else if (status === 'passed' || status === 'failed' || status === 'skipped') {
    if (!('finished_at' in info)) info['finished_at'] = utcNow();
  }
  phases[phase] = info;
  applyCompletion(run);
  saveRun(runDir, run);
  return run;
}

export function recordGate(runDir: string, gate: string, status: string): JsonObject {
  const run = loadRun(runDir);
  const gates = (run['gates'] ??= {}) as JsonObject;
  gates[gate] = status;
  applyCompletion(run);
  saveRun(runDir, run);
  return run;
}
