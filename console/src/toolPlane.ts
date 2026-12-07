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
  const bundled = join(config.pluginRoot, 'tools', 'atd', 'cli.js');
  if (existsSync(bundled)) {
    return { command: config.nodeBin, prefix: [bundled] };
  }
  const built = join(config.pluginRoot, 'tools', 'atd', 'dist', 'cli.js');
  if (existsSync(built)) {
    return { command: config.nodeBin, prefix: [built] };
  }
  const source = join(config.pluginRoot, 'tools', 'atd', 'cli.ts');
  if (existsSync(source) && hasTsx(config.pluginRoot)) {
    return { command: config.nodeBin, prefix: ['--import', 'tsx', source] };
  }
  throw new HttpError(
    500,
    'tool_missing',
    '找不到 ATD CLI：请先运行 npm run build 或 node build.mjs',
  );
}

/**
 * 供控制台展示给人执行的 CLI 命令；只返回命令文本，不读取或注入密钥。
 */
export function cliDisplayCommand(config: ConsoleConfig): string {
  const invocation = cliInvocation(config);
  return ['node', ...invocation.prefix].join(' ');
}

/**
 * 工具面子进程环境：默认剥离 ATD_LEDGER_KEY；只有签署、覆盖和 G4 需要它。
 */
export function buildToolEnv(allowLedgerKey: boolean): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (!allowLedgerKey) {
    delete env.ATD_LEDGER_KEY;
  }
  return env;
}

interface ExecToolOptions {
  timeout?: number;
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
  allowLedgerKey?: boolean;
}

async function execTool(
  cli: CliInvocation,
  argv: string[],
  options: ExecToolOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const env =
    options.env ?? buildToolEnv(options.allowLedgerKey === true);
  return execFileAsync(cli.command, [...cli.prefix, ...argv], {
    timeout: options.timeout ?? 10_000,
    ...(options.maxBuffer === undefined
      ? {}
      : { maxBuffer: options.maxBuffer }),
    env,
  });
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

export async function runSignals(
  config: ConsoleConfig,
): Promise<RunSignalBatch> {
  const cli = cliInvocation(config);
  try {
    const { stdout } = await execTool(
      cli,
      ['run-status-batch', '--root', config.root, '--json'],
      { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as RunSignalBatch;
    if (!parsed || !Array.isArray(parsed.items)) {
      throw new HttpError(422, 'tool_failed', 'CLI returned unexpected signals');
    }
    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const failure = error as { stderr?: string; message?: string };
    throw new HttpError(
      422,
      'tool_failed',
      (failure.stderr || failure.message || 'tool failed').trim(),
    );
  }
}

export async function runStatus(
  config: ConsoleConfig,
  runDir: string,
): Promise<RunStatus> {
  const cli = cliInvocation(config);
  try {
    const { stdout } = await execTool(
      cli,
      ['run-status', '--run-dir', runDir, '--json'],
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
    const argv = ['select-rules'];
    for (const root of rulesRoots) {
      argv.push('--rules-root', root);
    }
    argv.push('--report', report);
    const { stdout } = await execTool(cli, argv, { timeout: 10_000 });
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
  const argv = ['list-decisions', '--run-dir', runDir, '--json'];
  if (status) argv.push('--status', status);
  try {
    const { stdout } = await execTool(cli, argv, { timeout: 10_000 });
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
    const { stdout } = await execTool(
      cli,
      ['get-decision', '--run-dir', runDir, '--id', id, '--json'],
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

/* ------------------------------------------------------------------ */
/* 人工评审（HITL）                                                      */
/* ------------------------------------------------------------------ */

export type HitlStage = 'requirement' | 'strategy' | 'test_points' | 'cases';

export interface HitlConfig {
  requirement: boolean;
  strategy: boolean;
  test_points: boolean;
  cases: boolean;
}

export type ReviewStatus = 'open' | 'changes_requested' | 'approved' | 'cancelled';
export type ReviewItemKind = 'artifact' | 'test_point' | 'test_case';

export interface ReviewMark {
  item_id: string;
  artifact: string;
  item_kind: ReviewItemKind;
  verdict: 'problem';
  note: string;
  suggestion: string | null;
  content_hash: string;
  created_at: string;
  created_by: string;
  carried_from: string | null;
}

export interface ReviewTarget {
  artifact: string;
  path: string;
  item_kind: ReviewItemKind;
  content_hash: string;
  item_count: number;
}

export interface ReviewRecord {
  schema_version: '1.0';
  review_id: string;
  run_id: string;
  project_id: string;
  dag: string;
  stage: HitlStage;
  phase: string;
  round: number;
  previous_review_id: string | null;
  status: ReviewStatus;
  targets: ReviewTarget[];
  item_hashes: Record<string, string>;
  marks: ReviewMark[];
  changed_items: string[];
  created_at: string;
  created_by: string;
  submitted_at: string | null;
  submitted_by: string | null;
  approved_at: string | null;
  approved_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface ReviewView extends ReviewRecord {
  stale: boolean;
  active: boolean;
}

export interface ListReviewsResult {
  items: ReviewView[];
  errors: string[];
}

export interface ReviewMarkBody {
  item_id: string;
  note: string;
  suggestion?: string | null;
}

export interface SubmitReviewResult {
  ok: boolean;
  review: ReviewRecord;
  notified?: boolean;
}

const HITL_STAGES: readonly HitlStage[] = [
  'requirement',
  'strategy',
  'test_points',
  'cases',
];

const REVIEW_STATUSES = new Set<string>([
  'open',
  'changes_requested',
  'approved',
  'cancelled',
  'all',
]);

export const REVIEW_ERROR_STATUS: Record<string, number> = {
  invalid_request: 400,
  invalid_stage: 400,
  invalid_item: 400,
  unknown_review: 404,
  review_not_open: 409,
  review_not_active: 409,
  already_submitted: 409,
  review_stale: 409,
  artifact_unchanged: 409,
  out_of_scope_change: 409,
  locked: 423,
  io_error: 500,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateReviewStage(stage: string): HitlStage {
  if (!HITL_STAGES.includes(stage as HitlStage)) {
    throw new HttpError(400, 'invalid_stage', `未知阶段：${stage}`);
  }
  return stage as HitlStage;
}

function validateReviewStatus(status: string): ReviewStatus | 'all' {
  if (!REVIEW_STATUSES.has(status)) {
    throw new HttpError(400, 'invalid_request', `未知评审状态：${status}`);
  }
  return status as ReviewStatus | 'all';
}

/**
 * 运行 review/hitl CLI；失败时把 CLI 输出的 `error` 映射成 HttpError，
 * 与 decisions 工具面的错误映射保持一致。
 */
async function runReviewCli(
  config: ConsoleConfig,
  argv: string[],
  extraEnv?: NodeJS.ProcessEnv,
): Promise<unknown> {
  const cli = cliInvocation(config);
  try {
    const { stdout } = await execTool(cli, argv, {
      timeout: 10_000,
      env: { ...buildToolEnv(false), ...(extraEnv ?? {}) },
    });
    const parsed = parseJsonOrNull(stdout);
    if (parsed === null) {
      throw new HttpError(422, 'tool_failed', 'CLI returned non-JSON output');
    }
    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const failure = error as {
      stdout?: unknown;
      stderr?: string;
      message?: string;
    };
    const parsed = parseJsonOrNull(
      failure.stdout === undefined ? undefined : String(failure.stdout),
    );
    if (isRecord(parsed) && typeof parsed.error === 'string') {
      const code = parsed.error;
      throw new HttpError(
        REVIEW_ERROR_STATUS[code] ?? 422,
        code,
        typeof parsed.message === 'string' ? parsed.message : code,
      );
    }
    throw new HttpError(
      422,
      'tool_failed',
      (failure.stderr || failure.message || 'tool failed').trim(),
    );
  }
}

function asReviewRecord(value: unknown): ReviewRecord {
  if (!isRecord(value) || typeof value.review_id !== 'string') {
    throw new HttpError(422, 'tool_failed', 'CLI returned unexpected review');
  }
  return value as unknown as ReviewRecord;
}

export async function listReviews(
  config: ConsoleConfig,
  runDir: string,
  options: { stage?: string; status?: string; allRounds?: boolean } = {},
): Promise<ListReviewsResult> {
  const argv = ['list-reviews', '--run-dir', runDir, '--json'];
  if (options.stage !== undefined) {
    argv.push('--stage', validateReviewStage(options.stage));
  }
  if (options.status !== undefined) {
    argv.push('--status', validateReviewStatus(options.status));
  }
  if (options.allRounds) argv.push('--all-rounds');
  const parsed = await runReviewCli(config, argv);
  if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
    throw new HttpError(422, 'tool_failed', 'CLI returned unexpected review list');
  }
  return {
    items: parsed.items as ReviewView[],
    errors: Array.isArray(parsed.errors) ? parsed.errors.map(String) : [],
  };
}

export async function getReview(
  config: ConsoleConfig,
  runDir: string,
  input: { id?: string; stage?: string },
): Promise<ReviewView> {
  if ((input.id === undefined) === (input.stage === undefined)) {
    throw new HttpError(400, 'invalid_request', '必须且只能提供 id 或 stage');
  }
  const argv = ['get-review', '--run-dir', runDir, '--json'];
  if (input.id !== undefined) argv.push('--id', input.id);
  if (input.stage !== undefined) {
    argv.push('--stage', validateReviewStage(input.stage));
  }
  const parsed = await runReviewCli(config, argv);
  if (!isRecord(parsed) || typeof parsed.review_id !== 'string') {
    throw new HttpError(422, 'tool_failed', 'CLI returned unexpected review');
  }
  return parsed as unknown as ReviewView;
}

export async function markReviewItem(
  config: ConsoleConfig,
  runDir: string,
  id: string,
  body: ReviewMarkBody,
): Promise<ReviewRecord> {
  const argv = [
    'mark-review-item',
    '--run-dir',
    runDir,
    '--id',
    id,
    '--item',
    body.item_id,
    '--note',
    body.note,
  ];
  if (body.suggestion !== undefined && body.suggestion !== null) {
    argv.push('--suggestion', body.suggestion);
  }
  argv.push('--json');
  return asReviewRecord(await runReviewCli(config, argv));
}

export async function unmarkReviewItem(
  config: ConsoleConfig,
  runDir: string,
  id: string,
  itemId: string,
): Promise<ReviewRecord> {
  return asReviewRecord(
    await runReviewCli(config, [
      'unmark-review-item',
      '--run-dir',
      runDir,
      '--id',
      id,
      '--item',
      itemId,
      '--json',
    ]),
  );
}

export async function submitReview(
  config: ConsoleConfig,
  runDir: string,
  id: string,
  by?: string,
): Promise<SubmitReviewResult> {
  const argv = ['submit-review', '--run-dir', runDir, '--id', id, '--json'];
  if (by !== undefined && by.trim() !== '') {
    argv.push('--by', by);
  }
  const parsed = await runReviewCli(config, argv, {
    ATD_REVIEW_NOTIFY: '1',
  });
  if (!isRecord(parsed) || !isRecord(parsed.review)) {
    throw new HttpError(422, 'tool_failed', 'CLI returned unexpected review');
  }
  return {
    ok: parsed.ok !== false,
    review: parsed.review as unknown as ReviewRecord,
    notified: parsed.notified === true,
  };
}

export interface CoverageCheckResult {
  summary: Record<string, unknown>;
  metrics: Record<string, unknown>;
  gaps: unknown[];
}

export interface GateCheckResult {
  gate: string;
  status: string;
  blockers: string[];
  warnings: string[];
}

export interface WaiverToolInvoker {
  approveWaiver(
    runDir: string,
    inputFile: string,
    operator: string,
  ): Promise<{ waivers: string[] }>;
  checkCoverage(runDir: string): Promise<CoverageCheckResult>;
  checkGate(runDir: string, gate: 'G4'): Promise<GateCheckResult>;
}

function toolFailure(
  error: unknown,
  code: string,
  fallback: string,
): HttpError {
  const failure = error as {
    stdout?: string;
    stderr?: string;
    message?: string;
  };
  const parsed = parseJsonOrNull(failure.stdout);
  if (isRecord(parsed) && typeof parsed.message === 'string') {
    return new HttpError(422, code, parsed.message);
  }
  return new HttpError(
    422,
    code,
    (failure.stderr || failure.message || fallback).trim(),
  );
}

function toGateResult(value: unknown): GateCheckResult {
  if (
    !isRecord(value) ||
    typeof value.gate !== 'string' ||
    typeof value.status !== 'string'
  ) {
    throw new HttpError(422, 'tool_failed', 'CLI returned unexpected gate output');
  }
  return {
    gate: value.gate,
    status: value.status,
    blockers: Array.isArray(value.blockers)
      ? value.blockers.map(String)
      : [],
    warnings: Array.isArray(value.warnings)
      ? value.warnings.map(String)
      : [],
  };
}

export function createWaiverToolInvoker(
  config: ConsoleConfig,
): WaiverToolInvoker {
  const cli = cliInvocation(config);
  return {
    async approveWaiver(runDir, inputFile, operator) {
      let stdout: string;
      try {
        ({ stdout } = await execTool(
          cli,
          [
            'approve-waiver',
            '--run-dir',
            runDir,
            '--input',
            inputFile,
            '--operator',
            operator,
            '--json',
          ],
          { timeout: 30_000, allowLedgerKey: true },
        ));
      } catch (error) {
        throw toolFailure(error, 'sign_failed', 'approve-waiver failed');
      }
      const parsed = parseJsonOrNull(stdout);
      if (!isRecord(parsed) || !Array.isArray(parsed.waivers)) {
        throw new HttpError(
          422,
          'tool_failed',
          'CLI returned unexpected waiver output',
        );
      }
      return { waivers: parsed.waivers.map(String) };
    },

    async checkCoverage(runDir) {
      let stdout: string;
      try {
        ({ stdout } = await execTool(
          cli,
          ['check-coverage', '--run-dir', runDir, '--json'],
          { timeout: 60_000, allowLedgerKey: true },
        ));
      } catch (error) {
        throw toolFailure(error, 'coverage_failed', 'check-coverage failed');
      }
      const parsed = parseJsonOrNull(stdout);
      if (!isRecord(parsed)) {
        throw new HttpError(
          422,
          'tool_failed',
          'CLI returned unexpected coverage output',
        );
      }
      return {
        summary: isRecord(parsed.summary) ? parsed.summary : {},
        metrics: isRecord(parsed.metrics) ? parsed.metrics : {},
        gaps: Array.isArray(parsed.gaps) ? parsed.gaps : [],
      };
    },

    async checkGate(runDir, gate) {
      try {
        const { stdout } = await execTool(
          cli,
          ['check-gate', '--gate', gate, '--run-dir', runDir],
          { timeout: 60_000, allowLedgerKey: true },
        );
        return toGateResult(parseJsonOrNull(stdout));
      } catch (error) {
        const failure = error as { stdout?: string };
        const parsed = parseJsonOrNull(failure.stdout);
        if (isRecord(parsed) && typeof parsed.gate === 'string') {
          return toGateResult(parsed);
        }
        throw toolFailure(error, 'gate_failed', 'check-gate failed');
      }
    },
  };
}

export async function getHitl(
  config: ConsoleConfig,
  projectId: string,
): Promise<{ config: HitlConfig; exists: boolean; path: string }> {
  const parsed = await runReviewCli(config, [
    'get-hitl',
    '--root',
    config.root,
    '--project',
    projectId,
    '--json',
  ]);
  if (!isRecord(parsed) || !isRecord(parsed.config)) {
    throw new HttpError(422, 'tool_failed', 'CLI returned unexpected hitl config');
  }
  return {
    config: parsed.config as unknown as HitlConfig,
    exists: parsed.exists === true,
    path: typeof parsed.path === 'string' ? parsed.path : '',
  };
}

export async function setHitl(
  config: ConsoleConfig,
  projectId: string,
  body: Partial<HitlConfig>,
): Promise<{ config: HitlConfig }> {
  const enable: HitlStage[] = [];
  const disable: HitlStage[] = [];
  for (const stage of HITL_STAGES) {
    const value = body[stage];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') {
      throw new HttpError(400, 'invalid_request', `hitl.${stage} 必须是布尔值`);
    }
    if (value) enable.push(stage);
    else disable.push(stage);
  }
  if (enable.length === 0 && disable.length === 0) {
    throw new HttpError(400, 'invalid_request', '必须至少提供一个阶段');
  }
  const argv = [
    'set-hitl',
    '--root',
    config.root,
    '--project',
    projectId,
    '--json',
  ];
  if (enable.length > 0) argv.push('--enable', enable.join(','));
  if (disable.length > 0) argv.push('--disable', disable.join(','));
  const parsed = await runReviewCli(config, argv);
  if (!isRecord(parsed) || !isRecord(parsed.config)) {
    throw new HttpError(422, 'tool_failed', 'CLI returned unexpected hitl config');
  }
  return { config: parsed.config as unknown as HitlConfig };
}

export async function answerDecision(
  config: ConsoleConfig,
  runDir: string,
  id: string,
  body: AnswerDecisionBody,
): Promise<AnswerDecisionResult> {
  const cli = cliInvocation(config);
  const argv = [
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
    const { stdout } = await execTool(cli, argv, {
      timeout: 10_000,
      env: { ...buildToolEnv(false), ATD_DECISION_NOTIFY: '1' },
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
