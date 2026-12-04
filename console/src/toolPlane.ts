import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';

const execFileAsync = promisify(execFile);

export interface RunStatus {
  run_id: string;
  project_id: string;
  dag: string;
  state: string;
  current_phase: string | null;
  active_phases: string[];
  phases: Record<
    string,
    { status: string; started_at?: string; finished_at?: string }
  >;
  gates: Record<string, string>;
  progress: {
    total_modules: number;
    finished_modules: number;
    running_modules: string[];
  };
  pending_decisions: { source: string; message: string; id?: string }[];
  last_event_at: string | null;
}

export async function runStatus(
  config: ConsoleConfig,
  runDir: string,
): Promise<RunStatus> {
  const cli = join(config.repoRoot, 'tools', 'atd', 'cli.py');
  try {
    const { stdout } = await execFileAsync(
      config.pythonBin,
      [cli, 'run-status', '--run-dir', runDir, '--json'],
      { timeout: 10_000 },
    );
    return JSON.parse(stdout) as RunStatus;
  } catch (error) {
    const failure = error as { stderr?: string; message?: string };
    const message = (failure.stderr || failure.message || 'tool failed').trim();
    throw new HttpError(422, 'tool_failed', message);
  }
}

export interface SelectRulesResult {
  selected: unknown[];
  conflicts: string[];
}

export async function selectRules(
  config: ConsoleConfig,
  rulesRoot: string,
): Promise<SelectRulesResult> {
  const cli = join(config.repoRoot, 'tools', 'atd', 'cli.py');
  const directory = await mkdtemp(join(tmpdir(), 'atd-rules-'));
  const report = join(directory, 'report.json');
  try {
    const { stdout } = await execFileAsync(
      config.pythonBin,
      [cli, 'select-rules', '--rules-root', rulesRoot, '--report', report],
      { timeout: 10_000 },
    );
    const selected: unknown = JSON.parse(stdout);
    return {
      selected: Array.isArray(selected) ? selected : [],
      conflicts: [],
    };
  } catch (error) {
    const conflicts: string[] = [];
    try {
      const data = JSON.parse(await readFile(report, 'utf8')) as {
        conflicts?: unknown;
      };
      if (Array.isArray(data.conflicts)) {
        conflicts.push(...data.conflicts.map(String));
      }
    } catch {
      const failure = error as { stderr?: string; message?: string };
      conflicts.push(
        ...(failure.stderr || failure.message || 'select-rules failed')
          .trim()
          .split('\n')
          .filter(Boolean),
      );
    }
    return { selected: [], conflicts };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
