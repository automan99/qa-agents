/** 构建确定性的运行状态摘要。
 *
 * 所有字段都来自本地运行产物，且输出顺序稳定，供控制台与对话卡片共用。
 * 缺失或格式错误的文件不贡献任何数据，也不会让状态构建崩溃。
 */
import { existsSync } from 'node:fs';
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
