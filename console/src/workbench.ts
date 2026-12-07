import { join } from 'node:path';
import type { ConsoleConfig } from './config.js';
import { productOverview } from './product/requirements.js';
import { listRunReports } from './reports.js';
import { loadRunSignals } from './runSignals.js';
import type { RunSignalSummary } from './toolPlane.js';

export type InboxKind = 'review' | 'decision' | 'gate';

export interface InboxItem {
  id: string;
  kind: InboxKind;
  projectId: string;
  runId: string;
  dag: string;
  phase: string | null;
  count: number;
  reason: string;
  href: string;
  tone: 'danger' | 'warning' | 'accent';
  updatedAt: string;
}

export interface RunningRun {
  projectId: string;
  runId: string;
  dag: string;
  state: string;
  currentPhase: string | null;
  progress: {
    totalModules: number;
    finishedModules: number;
    runningModules: string[];
  };
  lastEventAt: string | null;
}

export interface CompletedRun {
  projectId: string;
  runId: string;
  dag: string;
  state: string;
  completedAt: string;
  hasReport: boolean;
}

export interface HealthItem {
  id: string;
  kind: 'missing_design' | 'unlinked_scripts' | 'uncommitted';
  label: string;
  detail?: string;
  count: number;
  href: string;
}

export interface WorkbenchView {
  inbox: InboxItem[];
  running: RunningRun[];
  completed: CompletedRun[];
  health: { items: HealthItem[]; warnings: string[] };
  counts: {
    pending: number;
    running: number;
    completed: number;
    uncommitted: number;
  };
  generatedAt: string;
  warnings: string[];
}

const CACHE_TTL_MS = 7_000;
let cache: { key: string; at: number; data: WorkbenchView } | null = null;

const RUNNING_STATES = new Set([
  'running',
  'in_progress',
  'active',
  'pending',
  'queued',
  'awaiting_review',
  'blocked',
]);

const COMPLETED_STATES = new Set([
  'passed',
  'succeed',
  'succeeded',
  'completed',
  'complete',
  'done',
]);

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toneRank(tone: InboxItem['tone']): number {
  if (tone === 'danger') return 0;
  if (tone === 'warning') return 1;
  return 2;
}

function runHref(projectId: string, runId: string, view: string): string {
  return `/runs/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}/${view}`;
}

function inboxFor(summary: RunSignalSummary): InboxItem[] {
  const items: InboxItem[] = [];
  const updatedAt = summary.last_event_at ?? '';
  const blocked = summary.state === 'blocked' || summary.state === 'failed';

  if (summary.pending_reviews.length > 0) {
    const first = summary.pending_reviews[0];
    items.push({
      id: `review:${summary.project_id}/${summary.run_id}`,
      kind: 'review',
      projectId: summary.project_id,
      runId: summary.run_id,
      dag: summary.dag,
      phase: first?.phase ?? summary.current_phase,
      count: summary.pending_reviews.length,
      reason: `有 ${summary.pending_reviews.length} 个阶段等待人工评审`,
      href: runHref(summary.project_id, summary.run_id, 'review'),
      tone: blocked ? 'danger' : 'warning',
      updatedAt,
    });
  }

  if (summary.open_decisions.length > 0) {
    const first = summary.open_decisions[0];
    items.push({
      id: `decision:${summary.project_id}/${summary.run_id}`,
      kind: 'decision',
      projectId: summary.project_id,
      runId: summary.run_id,
      dag: summary.dag,
      phase: first?.phase ?? summary.current_phase,
      count: summary.open_decisions.length,
      reason: `有 ${summary.open_decisions.length} 个决策等你回答`,
      href: runHref(summary.project_id, summary.run_id, 'overview'),
      tone: blocked ? 'danger' : 'warning',
      updatedAt,
    });
  }

  if (summary.failed_gates.length > 0) {
    items.push({
      id: `gate:${summary.project_id}/${summary.run_id}`,
      kind: 'gate',
      projectId: summary.project_id,
      runId: summary.run_id,
      dag: summary.dag,
      phase: summary.current_phase,
      count: summary.failed_gates.length,
      reason: `${summary.failed_gates.map((gate) => gate.gate).join('、')} 未通过`,
      href: runHref(summary.project_id, summary.run_id, 'gates'),
      tone: 'danger',
      updatedAt,
    });
  }
  return items;
}

function isRunning(summary: RunSignalSummary): boolean {
  if (COMPLETED_STATES.has(summary.state)) return false;
  if (summary.state === 'failed' || summary.state === 'cancelled') return false;
  return (
    RUNNING_STATES.has(summary.state) ||
    summary.active_phases.length > 0 ||
    summary.current_phase !== null
  );
}

function completedAt(summary: RunSignalSummary): string {
  let latest = summary.last_event_at ?? '';
  for (const info of Object.values(summary.phases)) {
    if (
      isDict(info) &&
      typeof info['finished_at'] === 'string' &&
      info['finished_at'] > latest
    ) {
      latest = info['finished_at'];
    }
  }
  return latest;
}

async function runHasReport(
  config: ConsoleConfig,
  projectId: string,
  runId: string,
): Promise<boolean> {
  try {
    const runDir = join(config.root, 'projects', projectId, 'runs', runId);
    const reports = await listRunReports(runDir);
    return reports.some((report) => report.available);
  } catch {
    return false;
  }
}

export async function workbenchView(
  config: ConsoleConfig,
): Promise<WorkbenchView> {
  const key = String(config.root);
  const now = Date.now();
  if (cache !== null && cache.key === key && now - cache.at < CACHE_TTL_MS) {
    return cache.data;
  }

  const [loaded, overview] = await Promise.all([
    loadRunSignals(config),
    productOverview(config),
  ]);

  const inbox: InboxItem[] = [];
  const running: RunningRun[] = [];
  const completed: CompletedRun[] = [];

  for (const summary of loaded.map.values()) {
    inbox.push(...inboxFor(summary));
    if (isRunning(summary)) {
      running.push({
        projectId: summary.project_id,
        runId: summary.run_id,
        dag: summary.dag,
        state: summary.state,
        currentPhase: summary.current_phase,
        progress: {
          totalModules: summary.progress.total_modules,
          finishedModules: summary.progress.finished_modules,
          runningModules: summary.progress.running_modules,
        },
        lastEventAt: summary.last_event_at,
      });
    }
    if (COMPLETED_STATES.has(summary.state)) {
      completed.push({
        projectId: summary.project_id,
        runId: summary.run_id,
        dag: summary.dag,
        state: summary.state,
        completedAt: completedAt(summary),
        hasReport: await runHasReport(
          config,
          summary.project_id,
          summary.run_id,
        ),
      });
    }
  }

  inbox.sort(
    (left, right) =>
      toneRank(left.tone) - toneRank(right.tone) ||
      right.updatedAt.localeCompare(left.updatedAt) ||
      left.runId.localeCompare(right.runId),
  );
  running.sort((left, right) =>
    (right.lastEventAt ?? '').localeCompare(left.lastEventAt ?? ''),
  );
  completed.sort((left, right) =>
    right.completedAt.localeCompare(left.completedAt),
  );

  const healthItems: HealthItem[] = [];
  const missingDesignItems = overview.requirements.filter(
    (item) => !item.hasDesign,
  );
  if (missingDesignItems.length > 0) {
    healthItems.push({
      id: 'missing_design',
      kind: 'missing_design',
      label: `${missingDesignItems.length} 个需求缺少设计文档`,
      detail: missingDesignItems
        .slice(0, 2)
        .map((item) => item.id)
        .join('、'),
      count: missingDesignItems.length,
      href: '/product?tab=health',
    });
  }
  const unlinkedItems = overview.requirements.filter(
    (item) => item.unlinkedScriptCount > 0,
  );
  const unlinkedScripts = unlinkedItems.reduce(
    (total, item) => total + item.unlinkedScriptCount,
    0,
  );
  if (unlinkedScripts > 0) {
    healthItems.push({
      id: 'unlinked_scripts',
      kind: 'unlinked_scripts',
      label: `${unlinkedScripts} 个脚本未关联用例`,
      detail: unlinkedItems
        .slice(0, 2)
        .map((item) => item.id)
        .join('、'),
      count: unlinkedScripts,
      href: '/product?tab=health',
    });
  }
  if (overview.uncommittedCount > 0) {
    healthItems.push({
      id: 'uncommitted',
      kind: 'uncommitted',
      label: `${overview.uncommittedCount} 个文件未提交`,
      detail: '最近提交后工作区仍有修改',
      count: overview.uncommittedCount,
      href: '/product?tab=health',
    });
  }

  const data: WorkbenchView = {
    inbox,
    running,
    completed: completed.slice(0, 8),
    health: {
      items: healthItems,
      warnings: overview.warnings,
    },
    counts: {
      pending: inbox.length,
      running: running.length,
      completed: completed.length,
      uncommitted: overview.uncommittedCount,
    },
    generatedAt: new Date().toISOString(),
    warnings: [...loaded.warnings, ...overview.warnings],
  };
  cache = { key, at: now, data };
  return data;
}

export function clearWorkbenchCache(): void {
  cache = null;
}
