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
  decisions: DecisionRecord[];
  decision_errors: string[];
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

export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
}

export interface DecisionAnswer {
  option_id: string | null;
  text: string;
  custom: string | null;
}

export interface DecisionRecord {
  schema_version: '1.0';
  decision_id: string;
  run_id: string;
  project_id: string;
  phase: string;
  agent: string | null;
  kind: 'clarify' | 'choose' | 'confirm';
  question: string;
  context: string | null;
  options: DecisionOption[];
  allow_custom: boolean;
  blocking: boolean;
  dedupe_key: string | null;
  source_refs: Array<Record<string, unknown>>;
  status: 'open' | 'answered' | 'expired' | 'cancelled';
  answer: DecisionAnswer | null;
  answered_via: 'cli' | 'console' | null;
  answered_by: string | null;
  created_at: string;
  answered_at: string | null;
  expires_at: string | null;
  consumed_at: string | null;
}

export interface ListDecisionsResult {
  items: DecisionRecord[];
  errors: string[];
}

export interface AnswerDecisionBody {
  option_id?: string;
  custom?: string;
}

export type AnswerDecisionResult =
  | { ok: true; decision: DecisionRecord; notified?: boolean }
  | {
      ok: false;
      error: string;
      message: string;
      decision?: DecisionRecord;
    };

function parseJsonOrNull(text: string | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function listDecisions(
  config: ConsoleConfig,
  runDir: string,
  status?: string,
): Promise<ListDecisionsResult> {
  const cli = cliInvocation(config);
  const argv = [...cli.prefix, 'list-decisions', '--run-dir', runDir, '--json'];
  if (status) argv.push('--status', status);
  try {
    const { stdout } = await execFileAsync(cli.command, argv, {
      timeout: 10_000,
    });
    const parsed = parseJsonOrNull(stdout) as ListDecisionsResult | null;
    if (!parsed) {
      throw new HttpError(422, 'tool_failed', 'CLI returned non-JSON output');
    }
    return parsed;
  } catch (error) {
    const failure = error as {
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const parsed = parseJsonOrNull(
      failure.stdout === undefined ? undefined : String(failure.stdout),
    ) as ListDecisionsResult | null;
    if (parsed && Array.isArray(parsed.items)) {
      return parsed;
    }
    throw new HttpError(
      422,
      'tool_failed',
      (failure.stderr || failure.message || 'tool failed').trim(),
    );
  }
}

export async function getDecision(
  config: ConsoleConfig,
  runDir: string,
  id: string,
): Promise<DecisionRecord> {
  const cli = cliInvocation(config);
  try {
    const { stdout } = await execFileAsync(
      cli.command,
      [...cli.prefix, 'get-decision', '--run-dir', runDir, '--id', id, '--json'],
      { timeout: 10_000 },
    );
    const parsed = parseJsonOrNull(stdout) as DecisionRecord | null;
    if (!parsed) {
      throw new HttpError(422, 'tool_failed', 'CLI returned non-JSON output');
    }
    return parsed;
  } catch (error) {
    const failure = error as {
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const parsed = parseJsonOrNull(
      failure.stdout === undefined ? undefined : String(failure.stdout),
    ) as { error?: string; message?: string } | null;
    if (parsed?.error === 'unknown_decision') {
      throw new HttpError(
        404,
        'unknown_decision',
        parsed.message ?? 'unknown decision',
      );
    }
    throw new HttpError(
      422,
      'tool_failed',
      (failure.stderr || failure.message || 'tool failed').trim(),
    );
  }
}

export async function answerDecision(
  config: ConsoleConfig,
  runDir: string,
  id: string,
  body: AnswerDecisionBody,
): Promise<AnswerDecisionResult> {
  const cli = cliInvocation(config);
  const argv = [
    ...cli.prefix,
    'answer-decision',
    '--run-dir',
    runDir,
    '--id',
    id,
    '--via',
    'console',
    '--json',
  ];
  if (body.option_id !== undefined) {
    argv.push('--option-id', body.option_id);
  }
  if (body.custom !== undefined) {
    argv.push('--custom', body.custom);
  }
  try {
    const { stdout } = await execFileAsync(cli.command, argv, {
      timeout: 10_000,
      env: { ...process.env, ATD_DECISION_NOTIFY: '1' },
    });
    const parsed = parseJsonOrNull(stdout) as AnswerDecisionResult | null;
    if (!parsed) {
      throw new HttpError(422, 'tool_failed', 'CLI returned non-JSON output');
    }
    return parsed;
  } catch (error) {
    const failure = error as {
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const parsed = parseJsonOrNull(
      failure.stdout === undefined ? undefined : String(failure.stdout),
    ) as AnswerDecisionResult | null;
    if (parsed && typeof parsed.ok === 'boolean') {
      return parsed;
    }
    throw new HttpError(
      422,
      'tool_failed',
      (failure.stderr || failure.message || 'tool failed').trim(),
    );
  }
}
