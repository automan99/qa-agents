/** P3 本地 pytest 执行适配器（`pytest-local`）。
 *
 * 只负责执行和采集原始证据：子进程运行 pytest，解析 JUnit XML，返回
 * `RawExecutionResult`。归一化、失败归因和门禁由工具平面完成。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { XMLParser, XMLValidator } from 'fast-xml-parser';

import { toAutomationSlug } from './automation_plan.js';
import {
  canonicalJson,
  sha256File,
  sha256Text,
  utcNow,
  writeTextAtomic,
} from './common.js';
import { validateEnvironmentProfile } from './environment_profile.js';
import { safeJoinWithin } from './security.js';
import type {
  ExecuteInput,
  ExecutionAdapter,
  ExecutionCaseResult,
  ExecutionEvidence,
  ExecutionPlanItem,
  PreflightCheck,
  PreflightInput,
  PreflightResult,
  RawExecutionResult,
} from './execution_types.js';

const PROVIDER = 'pytest-local' as const;
const PROVIDER_VERSION = '1.0.0';
const DEFAULT_PYTHON = 'python3';
const DEFAULT_TIMEOUT_MS = 600_000;
const VERSION_TIMEOUT_MS = 30_000;

export interface ProcessResult {
  status: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface PytestAdapterOptions {
  /** Default: "python3". */
  pythonBin?: string;
  /** Default: spawnSync wrapper. Inject a stub in tests. */
  runProcess?: (
    command: string,
    args: string[],
    options: { cwd: string; timeoutMs: number },
  ) => ProcessResult;
  /** Default: runDir/logs/execution-<compact timestamp>. */
  logDir?: string;
}

export interface JunitTestCase {
  name: string;
  classname: string;
  file: string | null;
  status: 'passed' | 'failed' | 'error' | 'skipped';
  duration_ms: number;
  message: string | null;
}

type Dict = Record<string, unknown>;

function defaultRunProcess(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
): ProcessResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    timeout: options.timeoutMs,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const timedOut =
    (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  let status: number;
  if (typeof result.status === 'number') {
    status = result.status;
  } else if (timedOut) {
    status = 124;
  } else if (result.error) {
    status = 127;
  } else {
    status = 0;
  }
  const stderr =
    result.stderr ??
    (result.error ? `${result.error.name}: ${result.error.message}` : '');
  return {
    status,
    stdout: result.stdout ?? '',
    stderr,
    timedOut,
  };
}

/** `YYYYMMDDHHmmss`，UTC，无冒号。 */
function compactTimestamp(date = new Date()): string {
  return date
    .toISOString()
    .slice(0, 19)
    .replace(/[-:]/g, '')
    .replace('T', '');
}

function firstVersion(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  return match ? match[1] : null;
}

function capturedOutput(processResult: ProcessResult): string {
  const text = (processResult.stderr || processResult.stdout || '').trim();
  return text || 'no output';
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function normalizePathText(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function stripPythonSuffix(value: string): string {
  return value.replace(/\.py$/i, '');
}

function stripParametrization(name: string): string {
  const index = name.indexOf('[');
  return index === -1 ? name : name.slice(0, index);
}

function testFunctionName(caseId: string): string {
  return `test_${toAutomationSlug(caseId) || 'case'}`;
}

/**
 * 增量执行只把受影响计划项的代码产物交给 pytest。
 *
 * 未受影响代码仍保留在同一个 codeRoot 中；如果直接对 codeRoot 运行 pytest，
 * 未受影响测试仍会被收集执行，甚至可能因无关文件的收集错误中断受影响执行。
 * 因此从 `code_artifact` 解析出选择项（文件路径），去重排序后只传这些路径。
 */
function pytestSelections(
  codeRoot: string,
  items: ExecutionPlanItem[],
): string[] {
  const selections = new Set<string>();
  for (const item of items) {
    const artifact = normalizePathText(String(item.code_artifact ?? ''));
    if (artifact === '') continue;
    // 代码产物必须是 codeRoot 内的相对路径；绝对路径或 `..` 越界直接拒绝，
    // 不能悄悄把 pytest 指向 codeRoot 之外。
    selections.add(safeJoinWithin(codeRoot, artifact));
  }
  return [...selections].sort();
}

/* ------------------------------------------------------------------ */
/* JUnit XML                                                           */
/* ------------------------------------------------------------------ */

const XML_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  allowBooleanAttributes: true,
});

function attr(node: unknown, name: string): string | null {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  const value = (node as Dict)[`@_${name}`];
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return null;
}

function elementText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    const text = (value as Dict)['#text'];
    if (typeof text === 'string') {
      const trimmed = text.trim();
      return trimmed || null;
    }
  }
  return null;
}

function elementMessage(value: unknown): string | null {
  const fromAttribute = attr(value, 'message');
  if (fromAttribute !== null && fromAttribute !== '') return fromAttribute;
  return elementText(value);
}

/** 递归收集所有 `testcase` 节点，兼容两种根形状与命名空间。 */
function collectTestcases(node: unknown, out: Dict[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectTestcases(item, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node as Dict)) {
    if (key === 'testcase') {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            out.push(item as Dict);
          }
        }
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        out.push(value as Dict);
      }
    } else {
      collectTestcases(value, out);
    }
  }
}

/** Parse a JUnit XML string into raw test cases (exported for tests). */
export function parseJunitXml(xml: string): JunitTestCase[] {
  if (typeof xml !== 'string' || xml.trim() === '') {
    throw new Error('invalid JUnit XML: empty document');
  }
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    throw new Error(`invalid JUnit XML: ${validation.err.msg}`);
  }
  const parsed = XML_PARSER.parse(xml) as unknown;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    (!('testsuites' in (parsed as Dict)) && !('testsuite' in (parsed as Dict)))
  ) {
    throw new Error('invalid JUnit XML: missing testsuite root');
  }

  const nodes: Dict[] = [];
  collectTestcases(parsed, nodes);

  return nodes.map((node) => {
    const name = attr(node, 'name') ?? '';
    const classname = attr(node, 'classname') ?? '';
    const file = attr(node, 'file');

    let status: JunitTestCase['status'] = 'passed';
    let message: string | null = null;
    if (node['error'] !== undefined) {
      status = 'error';
      message = elementMessage(node['error']);
    } else if (node['failure'] !== undefined) {
      status = 'failed';
      message = elementMessage(node['failure']);
    } else if (node['skipped'] !== undefined) {
      status = 'skipped';
      message = elementMessage(node['skipped']);
    }

    const seconds = Number(attr(node, 'time'));
    const durationMs =
      Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0;

    return { name, classname, file, status, duration_ms: durationMs, message };
  });
}

/* ------------------------------------------------------------------ */
/* Environment profile                                                 */
/* ------------------------------------------------------------------ */

const DEFAULT_PROFILE_RELATIVE_PATH = join(
  'artifacts',
  'environment-profile-ir.json',
);
const PROFILE_ERROR_LIMIT = 3;

function asDict(value: unknown): Dict | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Dict)
    : null;
}

function isAbsoluteHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim() === '') return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.hostname !== ''
  );
}

/** 只展示前几条校验错误，避免报告被长列表淹没。 */
function firstValidationErrors(errors: string[]): string {
  const shown = errors.slice(0, PROFILE_ERROR_LIMIT).join('；');
  return errors.length > PROFILE_ERROR_LIMIT
    ? `${shown}；…（共 ${errors.length} 条）`
    : shown;
}

/** 收集 `testbeds[].secret_refs` 与 `executors[].token_ref`，去重保序。 */
function collectSecretRefs(profile: Dict | null): string[] {
  if (profile === null) return [];
  const refs = new Set<string>();

  const testbeds = Array.isArray(profile['testbeds'])
    ? profile['testbeds']
    : [];
  for (const testbed of testbeds) {
    const dict = asDict(testbed);
    if (dict === null) continue;
    const secretRefs = dict['secret_refs'];
    if (!Array.isArray(secretRefs)) continue;
    for (const ref of secretRefs) {
      if (typeof ref === 'string' && ref.trim() !== '') refs.add(ref);
    }
  }

  const executors = Array.isArray(profile['executors'])
    ? profile['executors']
    : [];
  for (const executor of executors) {
    const dict = asDict(executor);
    if (dict === null) continue;
    const tokenRef = dict['token_ref'];
    if (typeof tokenRef === 'string' && tokenRef.trim() !== '') {
      refs.add(tokenRef);
    }
  }

  return [...refs];
}

/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

interface PreflightEvaluation {
  result: PreflightResult;
  pythonVersion: string | null;
  pytestVersion: string | null;
}

interface MappedTest {
  testcase: JunitTestCase;
}

export class PytestLocalAdapter implements ExecutionAdapter {
  private readonly pythonBin: string;
  private readonly runProcess: NonNullable<PytestAdapterOptions['runProcess']>;
  private readonly logDir: string | null;

  constructor(options: PytestAdapterOptions = {}) {
    this.pythonBin = options.pythonBin ?? DEFAULT_PYTHON;
    this.runProcess = options.runProcess ?? defaultRunProcess;
    this.logDir = options.logDir ?? null;
  }

  capabilities(): {
    provider: 'pytest-local';
    scenes: ['common'];
    requires_python: true;
    description: string;
  } {
    return {
      provider: PROVIDER,
      scenes: ['common'],
      requires_python: true,
      description:
        'Local pytest execution on the host Python; writes a JUnit XML report.',
    };
  }

  preflight(input: PreflightInput): PreflightResult {
    return this.evaluatePreflight(input).result;
  }

  execute(input: ExecuteInput): RawExecutionResult {
    const startedAt = utcNow();
    const planItems = Array.isArray(input.plan?.items) ? input.plan.items : [];
    const evaluation = this.evaluatePreflight({
      runDir: input.runDir,
      codeRoot: input.codeRoot,
      ...(input.environmentProfilePath !== undefined
        ? { environmentProfilePath: input.environmentProfilePath }
        : {}),
    });

    if (evaluation.result.status === 'fail') {
      const message = `preflight_failed: ${evaluation.result.blocking.join(', ')}`;
      const finishedAt = utcNow();
      return {
        provider: PROVIDER,
        provider_version: PROVIDER_VERSION,
        engine: 'pytest',
        engine_version: evaluation.pytestVersion,
        started_at: startedAt,
        finished_at: finishedAt,
        results: planItems.map((item) =>
          makeResult({
            item,
            status: 'blocked',
            failureCategory: 'environment',
            message,
            durationMs: 0,
            evidence: [],
          }),
        ),
        artifacts: [],
        metadata: {
          mock: false,
          preflight_failed: true,
          blocking: [...evaluation.result.blocking],
          env_fingerprint: evaluation.result.env_fingerprint,
        },
      };
    }

    // 空计划没有可执行选择项时显式报错，绝不退回 codeRoot：那会收集并执行
    // 未受影响用例，破坏增量执行语义。
    const selections = pytestSelections(input.codeRoot, planItems);
    if (selections.length === 0) {
      throw new Error(
        'no code artifacts selected for execution: refusing to run the whole code root',
      );
    }
    const targets = selections;

    const logDir =
      this.logDir !== null
        ? resolve(this.logDir)
        : join(input.runDir, 'logs', `execution-${compactTimestamp()}`);
    mkdirSync(logDir, { recursive: true });

    const junitPath = join(logDir, 'junit.xml');
    const stdoutPath = join(logDir, 'stdout.log');
    const stderrPath = join(logDir, 'stderr.log');
    const args = [
      '-m',
      'pytest',
      ...targets,
      `--junitxml=${junitPath}`,
      '-q',
    ];
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const command = `${this.pythonBin} ${args.join(' ')}`;

    let processResult: ProcessResult;
    try {
      processResult = this.runProcess(this.pythonBin, args, {
        cwd: input.codeRoot,
        timeoutMs,
      });
    } catch (error) {
      processResult = {
        status: 1,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
      };
    }

    writeTextAtomic(stdoutPath, processResult.stdout ?? '');
    writeTextAtomic(stderrPath, processResult.stderr ?? '');

    const junitExists = existsSync(junitPath);
    let parsedCases: JunitTestCase[] | null = null;
    if (junitExists) {
      try {
        parsedCases = parseJunitXml(readFileSync(junitPath, 'utf8'));
      } catch {
        parsedCases = null;
      }
    }

    const artifacts: ExecutionEvidence[] = [];
    if (junitExists) {
      artifacts.push({
        kind: 'junit',
        path: junitPath,
        hash: hashFileOrNull(junitPath),
      });
    }
    artifacts.push({
      kind: 'stdout_log',
      path: stdoutPath,
      hash: hashFileOrNull(stdoutPath),
    });
    artifacts.push({
      kind: 'stderr_log',
      path: stderrPath,
      hash: hashFileOrNull(stderrPath),
    });
    const junitEvidence = artifacts.filter((entry) => entry.kind === 'junit');

    let results: ExecutionCaseResult[];
    let unmappedTests: Array<Record<string, unknown>> = [];

    if (parsedCases === null) {
      const message = 'junit_missing_or_invalid';
      results = planItems.map((item) =>
        makeResult({
          item,
          status: 'error',
          failureCategory: 'environment',
          message,
          durationMs: 0,
          evidence: [],
        }),
      );
    } else {
      const mapping = mapTestcases(planItems, parsedCases);
      unmappedTests = mapping.unmapped;
      results = planItems.map((item) => {
        const mapped = mapping.byCaseId.get(item.case_id);
        if (!mapped) {
          return makeResult({
            item,
            status: 'blocked',
            failureCategory: 'other',
            message: 'missing_junit_result',
            durationMs: 0,
            evidence: [],
          });
        }
        const { testcase } = mapped;
        const status =
          testcase.status === 'failed'
            ? 'failed'
            : testcase.status === 'error'
              ? 'error'
              : testcase.status === 'skipped'
                ? 'skipped'
                : 'passed';
        const isFailure = status === 'failed' || status === 'error';
        return makeResult({
          item,
          status,
          failureCategory: null,
          message: isFailure ? testcase.message : null,
          skipReason: status === 'skipped' ? testcase.message : null,
          durationMs: testcase.duration_ms,
          evidence: junitEvidence,
        });
      });
    }

    return {
      provider: PROVIDER,
      provider_version: PROVIDER_VERSION,
      engine: 'pytest',
      engine_version: evaluation.pytestVersion,
      started_at: startedAt,
      finished_at: utcNow(),
      results,
      artifacts,
      metadata: {
        mock: false,
        command,
        exit_code: processResult.status,
        junit_path: junitPath,
        stdout_path: stdoutPath,
        stderr_path: stderrPath,
        unmapped_tests: unmappedTests,
        env_fingerprint: evaluation.result.env_fingerprint,
      },
    };
  }

  private evaluatePreflight(input: PreflightInput): PreflightEvaluation {
    const checks: PreflightCheck[] = [];
    const blocking: string[] = [];
    const cwd = existsSync(input.runDir) ? input.runDir : process.cwd();

    const pythonCheck = this.runVersionCommand(['--version'], cwd);
    let pythonVersion: string | null = null;
    let pythonAvailable = false;
    if (pythonCheck.status === 0) {
      pythonAvailable = true;
      pythonVersion = firstVersion(
        `${pythonCheck.stdout}\n${pythonCheck.stderr}`,
        /Python\s+(\d+\.\d+(?:\.\d+)?)/,
      );
      checks.push({
        check: 'python_available',
        status: 'pass',
        detail: pythonVersion ? `Python ${pythonVersion}` : 'python available',
      });
    } else {
      blocking.push('python_not_available');
      checks.push({
        check: 'python_available',
        status: 'fail',
        detail: `${this.pythonBin} --version failed (exit ${pythonCheck.status}): ${capturedOutput(pythonCheck)}`,
      });
    }

    let pytestVersion: string | null = null;
    let pytestAvailable = false;
    if (!pythonAvailable) {
      checks.push({
        check: 'pytest_available',
        status: 'skipped',
        detail: 'python unavailable',
      });
    } else {
      const pytestCheck = this.runVersionCommand(
        ['-m', 'pytest', '--version'],
        cwd,
      );
      if (pytestCheck.status === 0) {
        pytestAvailable = true;
        pytestVersion = firstVersion(
          `${pytestCheck.stdout}\n${pytestCheck.stderr}`,
          /pytest\s+(?:version\s+)?(\d+\.\d+(?:\.\d+)?)/i,
        );
        checks.push({
          check: 'pytest_available',
          status: 'pass',
          detail: pytestVersion ? `pytest ${pytestVersion}` : 'pytest available',
        });
      } else {
        blocking.push('pytest_not_available');
        checks.push({
          check: 'pytest_available',
          status: 'fail',
          detail: `pytest unavailable (exit ${pytestCheck.status}): ${capturedOutput(pytestCheck)}`,
        });
      }
    }

    const codeRootValid = isDirectory(input.codeRoot);
    if (!codeRootValid) blocking.push('code_root_missing');
    checks.push({
      check: 'code_root_exists',
      status: codeRootValid ? 'pass' : 'fail',
      detail: codeRootValid
        ? 'code root is a directory'
        : 'code root is missing or not a directory',
    });

    checks.push({
      check: 'junit_support',
      status: pytestAvailable ? 'pass' : 'skipped',
      detail: pytestAvailable
        ? 'junit xml output is built into pytest'
        : 'pytest unavailable',
    });

    const profileConfigured =
      (typeof input.environmentProfilePath === 'string' &&
        input.environmentProfilePath.trim() !== '') ||
      existsSync(join(input.runDir, DEFAULT_PROFILE_RELATIVE_PATH));
    const profileFingerprint = this.evaluateEnvironmentProfile(
      input,
      checks,
      blocking,
    );
    // 无环境配置时回退到 python/pytest 版本指纹（A.1 口径）；有配置但
    // 未声明指纹或配置无效时保持 null，避免掩盖失败。
    const envFingerprint =
      profileFingerprint ??
      (!profileConfigured && pythonVersion !== null && pytestVersion !== null
        ? sha256Text(
            canonicalJson({
              python_version: pythonVersion,
              pytest_version: pytestVersion,
            }),
          )
        : null);

    return {
      result: {
        provider: PROVIDER,
        provider_version: PROVIDER_VERSION,
        status: blocking.length === 0 ? 'pass' : 'fail',
        checks,
        blocking,
        env_fingerprint: envFingerprint,
      },
      pythonVersion,
      pytestVersion,
    };
  }

  /**
   * 解析并校验环境配置，追加 profile 相关 checks，并把阻断项写入 blocking。
   * 返回配置中的 `env_fingerprint`；无配置或缺失时返回 null。
   */
  private evaluateEnvironmentProfile(
    input: PreflightInput,
    checks: PreflightCheck[],
    blocking: string[],
  ): string | null {
    const explicit = input.environmentProfilePath;
    const defaultPath = join(input.runDir, DEFAULT_PROFILE_RELATIVE_PATH);
    let profilePath: string | null = null;
    if (typeof explicit === 'string' && explicit.trim() !== '') {
      profilePath = resolve(explicit);
    } else if (existsSync(defaultPath)) {
      profilePath = defaultPath;
    }

    if (profilePath === null) {
      checks.push({
        check: 'environment_profile',
        status: 'skipped',
        detail: 'no environment profile',
      });
      return null;
    }

    let text: string;
    try {
      text = readFileSync(profilePath, 'utf8');
    } catch (error) {
      checks.push({
        check: 'environment_profile',
        status: 'fail',
        detail: `cannot read environment profile: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
      blocking.push('environment_profile_invalid');
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      checks.push({
        check: 'environment_profile',
        status: 'fail',
        detail: `invalid environment profile JSON: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
      blocking.push('environment_profile_invalid');
      return null;
    }

    const errors = validateEnvironmentProfile(parsed);
    if (errors.length > 0) {
      checks.push({
        check: 'environment_profile',
        status: 'fail',
        detail: `invalid environment profile: ${firstValidationErrors(errors)}`,
      });
      blocking.push('environment_profile_invalid');
    } else {
      checks.push({
        check: 'environment_profile',
        status: 'pass',
        detail: `environment profile valid: ${profilePath}`,
      });
    }

    const profile = asDict(parsed);

    const envTypes =
      profile !== null && Array.isArray(profile['env_types'])
        ? profile['env_types'].filter(
            (entry): entry is string => typeof entry === 'string',
          )
        : [];
    const defaultEnvType =
      profile === null ? undefined : profile['default_env_type'];
    if (
      typeof defaultEnvType === 'string' &&
      defaultEnvType.trim() !== '' &&
      envTypes.includes(defaultEnvType)
    ) {
      checks.push({
        check: 'default_env_type',
        status: 'pass',
        detail: `default env type: ${defaultEnvType}`,
      });
    } else {
      checks.push({
        check: 'default_env_type',
        status: 'fail',
        detail: 'default_env_type is missing or not listed in env_types',
      });
      blocking.push('default_env_type_invalid');
    }

    const executors =
      profile !== null && Array.isArray(profile['executors'])
        ? profile['executors']
        : [];
    if (executors.length === 0) {
      checks.push({
        check: 'executor_url',
        status: 'skipped',
        detail: 'no executors declared',
      });
    } else {
      const firstExecutor = asDict(executors[0]);
      const baseUrl =
        firstExecutor === null ? undefined : firstExecutor['http_base_url'];
      if (isAbsoluteHttpUrl(baseUrl)) {
        checks.push({
          check: 'executor_url',
          status: 'pass',
          detail: `executor url: ${String(baseUrl)}`,
        });
      } else {
        checks.push({
          check: 'executor_url',
          status: 'fail',
          detail: 'executor http_base_url is not an absolute http(s) URL',
        });
        blocking.push('executor_url_invalid');
      }
    }

    for (const ref of collectSecretRefs(profile)) {
      const value = process.env[ref];
      if (typeof value === 'string' && value.trim() !== '') {
        checks.push({
          check: 'secret_ref',
          status: 'pass',
          detail: `secret ref resolved: ${ref}`,
        });
      } else {
        checks.push({
          check: 'secret_ref',
          status: 'skipped',
          detail: `secret ref not set: ${ref}`,
        });
      }
    }

    const fingerprint =
      profile === null ? undefined : profile['env_fingerprint'];
    return typeof fingerprint === 'string' && fingerprint.trim() !== ''
      ? fingerprint
      : null;
  }

  private runVersionCommand(args: string[], cwd: string): ProcessResult {
    try {
      return this.runProcess(this.pythonBin, args, {
        cwd,
        timeoutMs: VERSION_TIMEOUT_MS,
      });
    } catch (error) {
      return {
        status: 1,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

function hashFileOrNull(path: string): string | null {
  try {
    return sha256File(path);
  } catch {
    return null;
  }
}

interface MakeResultInput {
  item: ExecutionPlanItem;
  status: ExecutionCaseResult['status'];
  failureCategory: ExecutionCaseResult['failure_category'];
  message: string | null;
  skipReason?: string | null;
  durationMs: number;
  evidence: ExecutionEvidence[];
}

function makeResult(input: MakeResultInput): ExecutionCaseResult {
  return {
    case_id: input.item.case_id,
    code_artifact: input.item.code_artifact,
    status: input.status,
    duration_ms: input.durationMs,
    failure_category: input.failureCategory,
    skip_reason: input.skipReason ?? null,
    message: input.message,
    evidence: input.evidence,
    retry_of: null,
  };
}

interface TestcaseMapping {
  byCaseId: Map<string, MappedTest>;
  unmapped: Array<Record<string, unknown>>;
}

function artifactMatchesTestcase(
  item: ExecutionPlanItem,
  testcase: JunitTestCase,
): boolean {
  const artifact = stripPythonSuffix(
    normalizePathText(String(item.code_artifact ?? '')),
  );
  if (!artifact) return false;

  if (testcase.file) {
    const file = stripPythonSuffix(normalizePathText(testcase.file));
    if (file === artifact || file.endsWith(`/${artifact}`)) return true;
  }
  if (testcase.classname) {
    const classname = stripPythonSuffix(
      normalizePathText(stripParametrization(testcase.classname).replace(/\./g, '/')),
    );
    if (classname === artifact || classname.endsWith(`/${artifact}`)) {
      return true;
    }
  }
  return false;
}

function mapTestcases(
  items: ExecutionPlanItem[],
  testcases: JunitTestCase[],
): TestcaseMapping {
  const expectedNameToCaseId = new Map<string, string>();
  for (const item of items) {
    const expected = testFunctionName(item.case_id);
    if (!expectedNameToCaseId.has(expected)) {
      expectedNameToCaseId.set(expected, item.case_id);
    }
  }

  const byCaseId = new Map<string, MappedTest>();
  const unmapped: Array<Record<string, unknown>> = [];

  for (const testcase of testcases) {
    const stripped = stripParametrization(testcase.name);
    let caseId = expectedNameToCaseId.get(stripped) ?? null;

    if (caseId === null) {
      const candidates = items.filter((item) =>
        artifactMatchesTestcase(item, testcase),
      );
      if (candidates.length === 1) {
        caseId = candidates[0].case_id;
      }
    }

    if (caseId !== null && !byCaseId.has(caseId)) {
      byCaseId.set(caseId, { testcase });
    } else {
      unmapped.push({
        name: testcase.name,
        classname: testcase.classname,
        file: testcase.file,
        status: testcase.status,
      });
    }
  }

  return { byCaseId, unmapped };
}
