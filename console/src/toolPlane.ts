import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';

const execFileAsync = promisify(execFile);

/**
 * 解析 ATD CLI 的启动方式：
 * 1. 打包产物 `<repo>/tools/atd/cli.js`
 * 2. 本地构建 `<repo>/tools/atd/dist/cli.js`
 * 3. 开发兜底：`node --import tsx <repo>/tools/atd/cli.ts`
 */
interface CliInvocation {
  command: string;
  prefix: string[];
}

function hasTsx(root: string): boolean {
  return [
    join(root, 'node_modules', 'tsx', 'package.json'),
    join(root, '..', 'node_modules', 'tsx', 'package.json'),
  ].some((candidate) => existsSync(candidate));
}

function cliInvocation(config: ConsoleConfig): CliInvocation {
  const bundled = join(config.repoRoot, 'tools', 'atd', 'cli.js');
  if (existsSync(bundled)) {
    return { command: config.nodeBin, prefix: [bundled] };
  }
  const built = join(config.repoRoot, 'tools', 'atd', 'dist', 'cli.js');
  if (existsSync(built)) {
    return { command: config.nodeBin, prefix: [built] };
  }
  const source = join(config.repoRoot, 'tools', 'atd', 'cli.ts');
  if (existsSync(source) && hasTsx(config.repoRoot)) {
    return { command: config.nodeBin, prefix: ['--import', 'tsx', source] };
  }
  throw new HttpError(
    500,
    'tool_missing',
    '找不到 ATD CLI：请先运行 npm run build 或 node build.mjs',
  );
}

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
  const cli = cliInvocation(config);
  try {
    const { stdout } = await execFileAsync(
      cli.command,
      [...cli.prefix, 'run-status', '--run-dir', runDir, '--json'],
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
  rulesRoots: string[],
): Promise<SelectRulesResult> {
  const cli = cliInvocation(config);
  const directory = await mkdtemp(join(tmpdir(), 'atd-rules-'));
  const report = join(directory, 'report.json');
  try {
    const argv = [...cli.prefix, 'select-rules'];
    for (const root of rulesRoots) {
      argv.push('--rules-root', root);
    }
    argv.push('--report', report);
    const { stdout } = await execFileAsync(
      cli.command,
      argv,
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
