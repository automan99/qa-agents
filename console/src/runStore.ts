import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';
import { assertId, safeJoin } from './paths.js';
import { listRunReports } from './reports.js';
import { loadRunSignals, signalsFor, type RunSignals } from './runSignals.js';
import { runStatus, type RunStatus } from './toolPlane.js';

export interface RunListItem {
  projectId: string;
  runId: string;
  dag: string;
  state: string;
  currentPhase: string | null;
  updatedAt: string;
  lastEventAt: string | null;
  signals: RunSignals | null;
  hasReport: boolean;
}

interface RawRun {
  run_id?: string;
  project_id?: string;
  dag?: string;
  state?: string;
  created_at?: string;
  updated_at?: string;
  phases?: Record<string, { status?: string; started_at?: string; finished_at?: string }>;
}

async function readdirSafe(path: string): Promise<Dirent[]> {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

function currentPhase(run: RawRun): string | null {
  let phase: string | null = null;
  for (const [id, info] of Object.entries(run.phases ?? {})) {
    if (info?.status === 'running') {
      phase = id;
    }
  }
  return phase;
}

function updatedAt(run: RawRun): string {
  let latest =
    (typeof run.updated_at === 'string' ? run.updated_at : '') ||
    (typeof run.created_at === 'string' ? run.created_at : '');
  for (const info of Object.values(run.phases ?? {})) {
    for (const value of [info?.started_at, info?.finished_at]) {
      if (typeof value === 'string' && value > latest) {
        latest = value;
      }
    }
  }
  return latest;
}

export async function listRuns(config: ConsoleConfig): Promise<RunListItem[]> {
  const items: RunListItem[] = [];
  const projectsDir = join(config.root, 'projects');
  for (const project of await readdirSafe(projectsDir)) {
    if (!project.isDirectory()) {
      continue;
    }
    const runsDir = join(projectsDir, project.name, 'runs');
    for (const run of await readdirSafe(runsDir)) {
      if (!run.isDirectory()) {
        continue;
      }
      let raw: RawRun;
      try {
        raw = JSON.parse(
          await readFile(join(runsDir, run.name, 'run.json'), 'utf8'),
        ) as RawRun;
      } catch {
        continue;
      }
      const reports = await listRunReports(join(runsDir, run.name));
      items.push({
        projectId: raw.project_id ?? project.name,
        runId: raw.run_id ?? run.name,
        dag: raw.dag ?? '',
        state: raw.state ?? '',
        currentPhase: currentPhase(raw),
        updatedAt: updatedAt(raw),
        lastEventAt: null,
        signals: null,
        hasReport: reports.some((report) => report.available),
      });
    }
  }
  items.sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.runId.localeCompare(b.runId),
  );

  const { map } = await loadRunSignals(config);
  for (const item of items) {
    const summary = map.get(`${item.projectId}/${item.runId}`);
    if (summary !== undefined) {
      item.lastEventAt = summary.last_event_at ?? item.updatedAt;
      item.signals = signalsFor(summary);
    } else {
      item.lastEventAt = item.updatedAt;
    }
  }
  return items;
}

export async function listProjects(config: ConsoleConfig): Promise<string[]> {
  const projectsDir = join(config.root, 'projects');
  const projects: string[] = [];
  for (const entry of await readdirSafe(projectsDir)) {
    if (!entry.isDirectory()) {
      continue;
    }
    try {
      if ((await stat(join(projectsDir, entry.name, 'runs'))).isDirectory()) {
        projects.push(entry.name);
      }
    } catch {
      continue;
    }
  }
  return projects.sort();
}

export async function getRun(
  config: ConsoleConfig,
  projectId: string,
  runId: string,
): Promise<RunStatus & { runDir: string; has_waivers: boolean }> {
  assertId(projectId, 'projectId');
  assertId(runId, 'runId');
  const runDir = safeJoin(config.root, 'projects', projectId, 'runs', runId);
  let raw: string;
  try {
    raw = await readFile(join(runDir, 'run.json'), 'utf8');
  } catch {
    throw new HttpError(
      404,
      'run_not_found',
      `run not found: ${projectId}/${runId}`,
    );
  }
  try {
    JSON.parse(raw);
  } catch {
    throw new HttpError(
      422,
      'invalid_run',
      `invalid run.json: ${projectId}/${runId}`,
    );
  }
  const status = await runStatus(config, runDir);
  const hasWaivers =
    (await fileExists(join(runDir, 'waiver-requests.json'))) ||
    (await fileExists(join(runDir, 'artifacts', 'coverage-waiver.json')));
  return { ...status, runDir, has_waivers: hasWaivers };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
