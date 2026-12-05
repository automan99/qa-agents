/** 确定性 mock 执行适配器（`mock-pytest`）。
 *
 * 只返回伪造的执行结果，用于契约与门禁测试；不读取文件系统、不运行任何代码。
 * 真实保障必须使用 `pytest-local` / `lingce-pytest`，非 conformance 运行中
 * E-G3 一旦发现 `mock-*` 证据就会阻断。
 */
import { utcNow } from './common.js';
import type {
  AdapterCapabilities,
  ExecuteInput,
  ExecutionAdapter,
  ExecutionCaseResult,
  PreflightInput,
  PreflightResult,
  RawExecutionResult,
} from './execution_types.js';

export const MOCK_PROVIDER_VERSION = '1.0.0';
export const MOCK_DEFAULT_DURATION_MS = 1;

interface MockOverride {
  status: ExecutionCaseResult['status'];
  failure_category: ExecutionCaseResult['failure_category'];
  skip_reason: string | null;
  message: string | null;
  duration_ms: number;
}

function buildOverrides(input: ExecuteInput): Map<string, MockOverride> {
  const overrides = new Map<string, MockOverride>();
  if (!Array.isArray(input.mockResults)) return overrides;
  for (const entry of input.mockResults) {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      typeof entry.case_id !== 'string' ||
      entry.case_id === ''
    ) {
      continue;
    }
    overrides.set(entry.case_id, {
      status: entry.status,
      failure_category: entry.failure_category ?? null,
      skip_reason: entry.skip_reason ?? null,
      message: entry.message ?? null,
      duration_ms:
        typeof entry.duration_ms === 'number' && Number.isFinite(entry.duration_ms)
          ? entry.duration_ms
          : MOCK_DEFAULT_DURATION_MS,
    });
  }
  return overrides;
}

/** 未提供 override 时用例默认通过，持续 1ms，无失败归因。 */
function resultFor(
  caseId: string,
  codeArtifact: string,
  override: MockOverride | undefined,
): ExecutionCaseResult {
  return {
    case_id: caseId,
    code_artifact: codeArtifact,
    status: override?.status ?? 'passed',
    duration_ms: override?.duration_ms ?? MOCK_DEFAULT_DURATION_MS,
    failure_category: override?.failure_category ?? null,
    skip_reason: override?.skip_reason ?? null,
    message: override?.message ?? null,
    evidence: [],
    retry_of: null,
  };
}

export class MockExecutionAdapter implements ExecutionAdapter {
  capabilities(): AdapterCapabilities {
    return {
      provider: 'mock-pytest',
      scenes: [],
      requires_python: false,
      description:
        'Deterministic mock provider: returns fake execution results and must not be used for real assurance.',
    };
  }

  preflight(_input: PreflightInput): PreflightResult {
    return {
      provider: 'mock-pytest',
      provider_version: MOCK_PROVIDER_VERSION,
      status: 'pass',
      checks: [
        {
          check: 'mock_provider',
          status: 'pass',
          detail: 'deterministic mock; not a real execution',
        },
      ],
      blocking: [],
      env_fingerprint: null,
    };
  }

  execute(input: ExecuteInput): RawExecutionResult {
    const overrides = buildOverrides(input);
    const items = Array.isArray(input.plan.items) ? input.plan.items : [];
    const results = items.map((item) =>
      resultFor(
        item.case_id,
        item.code_artifact,
        overrides.get(item.case_id),
      ),
    );

    // 同一时间戳让重复执行在字节层面保持一致。
    const timestamp = utcNow();
    return {
      provider: 'mock-pytest',
      provider_version: MOCK_PROVIDER_VERSION,
      engine: 'pytest',
      engine_version: null,
      started_at: timestamp,
      finished_at: timestamp,
      results,
      artifacts: [],
      metadata: { mock: true },
    };
  }
}

export const mock_execution_adapter = MockExecutionAdapter;
