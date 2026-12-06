/** 构建确定性的运行状态摘要。
 *
 * 所有字段都来自本地运行产物，且输出顺序稳定，供控制台与对话卡片共用。
 * 缺失或格式错误的文件不贡献任何数据，也不会让状态构建崩溃。
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { readEvents } from './audit.js';
import { isDict, loadJson } from './common.js';
import { listDecisions } from './decisions.js';
import { listReviews } from './hitl.js';

const TERMINAL_GATE_STATUSES = ['fail', 'failed', 'blocked'];

type JsonObject = Record<string, unknown>;

function loadOptionalJson(path: string): JsonObject | null {
  if (!existsSync(path)) return null;
  try {
    return loadJson(path);
  } catch {
    return null;
  }
}

function valueOr<T>(record: JsonObject, key: string, fallback: T): unknown | T {
  return key in record ? record[key] : fallback;
}

function copyPhases(raw: unknown): Record<string, JsonObject> {
  const phases: Record<string, JsonObject> = {};
  if (!isDict(raw)) return phases;
  for (const [phase, info] of Object.entries(raw)) {
    if (!isDict(info)) continue;
    const entry: JsonObject = {};
    for (const key of ['status', 'started_at', 'finished_at']) {
      if (key in info) entry[key] = info[key];
    }
    phases[phase] = entry;
  }
  return phases;
}

function computeActivePhases(events: JsonObject[]): string[] {
  const active: string[] = [];
  for (const event of events) {
    const phase = event['phase'];
    if (typeof phase !== 'string') continue;
    const kind = event['event'];
    if (kind === 'phase_started') {
      if (!active.includes(phase)) active.push(phase);
    } else if (kind === 'phase_finished') {
      const index = active.indexOf(phase);
      if (index !== -1) active.splice(index, 1);
    }
  }
  return active;
}

function moduleProgress(runDir: string): JsonObject {
  const plan = loadOptionalJson(join(runDir, 'artifacts', 'module-plan.json')) ?? {};
  const planModules = plan['modules'];
  const total = isDict(planModules) ? Object.keys(planModules).length : 0;

  const progress =
    loadOptionalJson(join(runDir, 'artifacts', 'module-progress.json')) ?? {};
  const modules = isDict(progress['modules']) ? progress['modules'] : {};

  let finished = 0;
  const running: string[] = [];
  for (const [name, info] of Object.entries(modules)) {
    const status = isDict(info) ? info['status'] : undefined;
    if (status === 'passed') finished += 1;
    else if (status === 'running') running.push(name);
  }

  return {
    total_modules: total,
    finished_modules: finished,
    running_modules: [...running].sort(),
  };
}

function pendingDecisions(
  runDir: string,
  events: JsonObject[],
  gates: JsonObject,
): JsonObject[] {
  const decisions: JsonObject[] = [];

  for (const event of events) {
    if (event['event'] === 'decision_required') {
      if (
        typeof event['decision_id'] === 'string' &&
        event['decision_id'].length > 0
      ) {
        continue;
      }
      decisions.push({
        source: 'event',
        message: valueOr(event, 'message', ''),
      });
    }
  }

  const conflictIr =
    loadOptionalJson(join(runDir, 'artifacts', 'conflict-ir.json')) ?? {};
  const conflicts = conflictIr['conflicts'];
  if (Array.isArray(conflicts)) {
    for (const conflict of conflicts) {
      if (isDict(conflict) && conflict['status'] === 'open') {
        decisions.push({
          source: 'conflict_ir',
          id: valueOr(conflict, 'id', ''),
          message: valueOr(conflict, 'description', ''),
        });
      }
    }
  }

  const ruleConflicts =
    loadOptionalJson(join(runDir, 'gates', 'rule-conflicts.json')) ?? {};
  const ruleList = ruleConflicts['conflicts'];
  if (Array.isArray(ruleList)) {
    for (const conflict of ruleList) {
      decisions.push({ source: 'rule_conflicts', message: String(conflict) });
    }
  }

  for (const [gate, status] of Object.entries(gates)) {
    if (TERMINAL_GATE_STATUSES.includes(String(status))) {
      decisions.push({
        source: 'gate',
        id: gate,
        message: `${gate} ${String(status)}`,
      });
    }
  }

  return decisions;
}

export function buildRunStatus(runDir: string): JsonObject {
  const run = loadOptionalJson(join(runDir, 'run.json')) ?? {};
  let events: JsonObject[];
  try {
    events = readEvents(runDir);
  } catch {
    events = [];
  }
  const phases = copyPhases(run['phases']);

  const gatesRaw = run['gates'];
  const gates: JsonObject = isDict(gatesRaw) ? { ...gatesRaw } : {};

  const activePhases = computeActivePhases(events);
  let currentPhase: string | null;
  if (activePhases.length > 0) {
    currentPhase = activePhases[activePhases.length - 1];
  } else {
    currentPhase = null;
    for (const [phase, info] of Object.entries(phases)) {
      if (
        info['status'] === 'running' ||
        info['status'] === 'awaiting_review'
      ) {
        currentPhase = phase;
      }
    }
  }

  let lastEventAt: unknown = null;
  if (events.length > 0) {
    const last = events[events.length - 1];
    lastEventAt = 'timestamp' in last ? last['timestamp'] : null;
  }

  const decisionList = listDecisions(runDir, { status: 'all' });
  const reviewList = listReviews(runDir, { allRounds: false });
  const reviews = reviewList.items.map((item) => ({
    ...item,
    mark_count: item.marks.length,
  }));
  const pendingReviews = reviews.filter(
    (item) => item.status === 'open' || item.status === 'changes_requested',
  );

  return {
    run_id: valueOr(run, 'run_id', ''),
    project_id: valueOr(run, 'project_id', ''),
    dag: valueOr(run, 'dag', ''),
    state: valueOr(run, 'state', ''),
    current_phase: currentPhase,
    active_phases: activePhases,
    phases,
    gates,
    progress: moduleProgress(runDir),
    decisions: decisionList.items,
    decision_errors: decisionList.errors,
    pending_decisions: pendingDecisions(runDir, events, gates),
    hitl: 'hitl' in run ? run['hitl'] : null,
    reviews,
    pending_reviews: pendingReviews,
    review_errors: reviewList.errors,
    last_event_at: lastEventAt,
  };
}

/* ------------------------------------------------------------------ */
/* 批量信号索引（控制台工作台 / 运行列表，只读）                         */
/* ------------------------------------------------------------------ */

export interface RunSignalReview {
  review_id: string;
  stage: string;
  phase: string;
  round: number;
  status: string;
  mark_count: number;
}

export interface RunSignalDecision {
  decision_id: string;
  phase: string;
  kind: string;
  question: string;
  blocking: boolean;
}

export interface RunSignalGate {
  gate: string;
  status: string;
}

export interface RunSignalSummary {
  run_dir: string;
  run_id: string;
  project_id: string;
  dag: string;
  state: string;
  current_phase: string | null;
  active_phases: string[];
  phases: Record<string, unknown>;
  gates: Record<string, unknown>;
  progress: {
    total_modules: number;
    finished_modules: number;
    running_modules: string[];
  };
  last_event_at: string | null;
  pending_reviews: RunSignalReview[];
  open_decisions: RunSignalDecision[];
  failed_gates: RunSignalGate[];
}

export interface RunSignalBatch {
  items: RunSignalSummary[];
  errors: string[];
}

function compactReview(review: JsonObject): RunSignalReview {
  return {
    review_id: String(review['review_id'] ?? ''),
    stage: String(review['stage'] ?? ''),
    phase: String(review['phase'] ?? ''),
    round: Number(review['round'] ?? 0),
    status: String(review['status'] ?? ''),
    mark_count: Array.isArray(review['marks']) ? review['marks'].length : 0,
  };
}

function compactDecision(decision: JsonObject): RunSignalDecision {
  return {
    decision_id: String(decision['decision_id'] ?? ''),
    phase: String(decision['phase'] ?? ''),
    kind: String(decision['kind'] ?? ''),
    question: String(decision['question'] ?? ''),
    blocking: decision['blocking'] === true,
  };
}

function compactStatus(runDir: string, status: JsonObject): RunSignalSummary {
  const phases = isDict(status['phases']) ? status['phases'] : {};
  const gates = isDict(status['gates']) ? status['gates'] : {};
  const progress = isDict(status['progress']) ? status['progress'] : {};
  const pending = Array.isArray(status['pending_reviews'])
    ? status['pending_reviews']
    : [];
  const decisions = Array.isArray(status['decisions']) ? status['decisions'] : [];
  const openDecisions = decisions.filter(
    (decision): decision is JsonObject =>
      isDict(decision) && decision['status'] === 'open',
  );
  const failedGates = Object.entries(gates)
    .filter(([, value]) => TERMINAL_GATE_STATUSES.includes(String(value)))
    .map(([gate, value]) => ({ gate, status: String(value) }));

  return {
    run_dir: runDir,
    run_id: String(status['run_id'] ?? ''),
    project_id: String(status['project_id'] ?? ''),
    dag: String(status['dag'] ?? ''),
    state: String(status['state'] ?? ''),
    current_phase:
      typeof status['current_phase'] === 'string'
        ? status['current_phase']
        : null,
    active_phases: Array.isArray(status['active_phases'])
      ? status['active_phases'].map(String)
      : [],
    phases,
    gates,
    progress: {
      total_modules: Number(progress['total_modules'] ?? 0),
      finished_modules: Number(progress['finished_modules'] ?? 0),
      running_modules: Array.isArray(progress['running_modules'])
        ? progress['running_modules'].map(String)
        : [],
    },
    last_event_at:
      typeof status['last_event_at'] === 'string'
        ? status['last_event_at']
        : null,
    pending_reviews: pending.filter(isDict).map(compactReview),
    open_decisions: openDecisions.map(compactDecision),
    failed_gates: failedGates,
  };
}

/** 一次扫描 `<root>/projects/<project>/runs/<run>`，输出紧凑信号索引。 */
export function buildRunSignals(root: string): RunSignalBatch {
  const items: RunSignalSummary[] = [];
  const errors: string[] = [];
  const projectsDir = join(root, 'projects');
  let projects: string[];
  try {
    projects = readdirSync(projectsDir);
  } catch {
    return { items, errors };
  }

  for (const project of projects) {
    const runsDir = join(projectsDir, project, 'runs');
    let runs: string[];
    try {
      runs = readdirSync(runsDir);
    } catch {
      continue;
    }
    for (const run of runs) {
      const runDir = join(runsDir, run);
      if (!existsSync(join(runDir, 'run.json'))) {
        continue;
      }
      try {
        // buildRunStatus is tolerant of malformed JSON; validate first so a
        // corrupt run.json is reported instead of becoming an empty signal.
        loadJson(join(runDir, 'run.json'));
        const status = buildRunStatus(runDir);
        if (typeof status['run_id'] !== 'string' || status['run_id'] === '') {
          throw new Error('run.json missing run_id');
        }
        items.push(compactStatus(runDir, status));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${runDir}: ${message}`);
      }
    }
  }

  items.sort(
    (left, right) =>
      String(right.last_event_at ?? '').localeCompare(
        String(left.last_event_at ?? ''),
      ) || left.run_id.localeCompare(right.run_id),
  );
  return { items, errors };
}
