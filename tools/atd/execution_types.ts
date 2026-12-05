/**
 * 执行适配器的共享类型（P3）。
 *
 * 适配器只负责执行和采集原始结果；归一化、哈希、归因和门禁由工具平面完成。
 * 该文件只含类型和常量，不含宿主或 provider 逻辑。
 */

export const EXECUTION_STATUSES = [
  'passed',
  'failed',
  'skipped',
  'error',
  'blocked',
] as const;

export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const FAILURE_CATEGORIES = [
  'environment',
  'case_defect',
  'sut_bug',
  'capability_missing',
  'code_defect',
  'other',
] as const;

export type FailureCategory = (typeof FAILURE_CATEGORIES)[number] | null;

export type ExecutionProvider = 'mock-pytest' | 'pytest-local';

export interface ExecutionEvidence {
  kind: string;
  path: string;
  hash: string | null;
}

export interface ExecutionCaseResult {
  case_id: string;
  code_artifact: string;
  status: ExecutionStatus;
  duration_ms: number;
  failure_category: FailureCategory;
  skip_reason: string | null;
  message: string | null;
  evidence: ExecutionEvidence[];
  retry_of: string | null;
}

export interface RawExecutionResult {
  provider: ExecutionProvider;
  provider_version: string;
  engine: 'pytest';
  engine_version: string | null;
  started_at: string;
  finished_at: string;
  results: ExecutionCaseResult[];
  artifacts: ExecutionEvidence[];
  metadata: Record<string, unknown>;
}

export interface PreflightCheck {
  check: string;
  status: 'pass' | 'fail' | 'skipped';
  detail: string;
}

export interface PreflightResult {
  provider: ExecutionProvider;
  provider_version: string;
  status: 'pass' | 'fail';
  checks: PreflightCheck[];
  blocking: string[];
  env_fingerprint: string | null;
}

export interface AdapterCapabilities {
  provider: ExecutionProvider;
  scenes: string[];
  requires_python: boolean;
  description: string;
}

export interface ExecutionPlanItem {
  case_id: string;
  code_artifact: string;
  env_type: string;
  testbed: string | null;
  scenes: string[];
  shard_id: string;
}

export interface ExecuteInput {
  runDir: string;
  codeRoot: string;
  /**
   * Optional explicit environment profile path. When omitted the adapter looks
   * for `<runDir>/artifacts/environment-profile-ir.json`.
   */
  environmentProfilePath?: string;
  plan: {
    code_root?: string;
    items: ExecutionPlanItem[];
  };
  /** Optional per-case mock statuses for mock-pytest. */
  mockResults?: Array<{
    case_id: string;
    status: ExecutionStatus;
    failure_category?: FailureCategory;
    skip_reason?: string | null;
    message?: string | null;
    duration_ms?: number;
  }>;
  timeoutMs?: number;
}

export interface PreflightInput {
  runDir: string;
  codeRoot: string;
  /**
   * Optional explicit environment profile path. When omitted the adapter looks
   * for `<runDir>/artifacts/environment-profile-ir.json`.
   */
  environmentProfilePath?: string;
}

export interface ExecutionAdapter {
  capabilities(): AdapterCapabilities;
  preflight(input: PreflightInput): PreflightResult;
  execute(input: ExecuteInput): RawExecutionResult;
}
