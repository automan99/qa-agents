/** P3 预检写入器：调用适配器预检并写入 `preflight-report-ir.json`。
 *
 * 报告只记录预检结果；阻断裁决由工具平面和 E-G3 完成。
 */
import { join } from 'node:path';

import {
  canonicalJson,
  loadJson,
  sha256Text,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import type { PreflightCheck, PreflightResult } from './execution_types.js';

export interface PreflightExecutionOptions {
  runDir: string;
  codeRoot: string;
  /** Optional explicit environment profile path forwarded to the adapter. */
  environmentProfilePath?: string;
  adapter: {
    preflight(input: {
      runDir: string;
      codeRoot: string;
      environmentProfilePath?: string;
    }): PreflightResult;
  };
}

export interface PreflightExecutionResult {
  reportPath: string;
  report: Record<string, unknown>;
  result: PreflightResult;
}

function readRunMeta(runDir: string): { projectId: string; taskId: string } {
  try {
    const run = loadJson(join(runDir, 'run.json'));
    const projectId =
      typeof run['project_id'] === 'string' && run['project_id']
        ? run['project_id']
        : 'unknown';
    const taskId =
      typeof run['task_id'] === 'string' && run['task_id']
        ? run['task_id']
        : 'unknown';
    return { projectId, taskId };
  } catch {
    return { projectId: 'unknown', taskId: 'unknown' };
  }
}

function normalizeCheck(check: PreflightCheck): Record<string, unknown> {
  return { ...check };
}

export function preflightExecution(
  options: PreflightExecutionOptions,
): PreflightExecutionResult {
  const result = options.adapter.preflight({
    runDir: options.runDir,
    codeRoot: options.codeRoot,
    ...(options.environmentProfilePath !== undefined
      ? { environmentProfilePath: options.environmentProfilePath }
      : {}),
  });
  const { projectId, taskId } = readRunMeta(options.runDir);

  const core = {
    provider: result.provider,
    provider_version: result.provider_version,
    status: result.status,
    checks: result.checks.map(normalizeCheck),
    blocking: [...result.blocking],
    env_fingerprint: result.env_fingerprint,
  };
  const coreHash = sha256Text(canonicalJson(core));
  const coreHex = coreHash.slice('sha256:'.length);

  const report: Record<string, unknown> = {
    artifact_id: `PFR-${coreHex.slice(0, 12)}`,
    artifact_type: 'preflight_report_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: [{ artifact: 'run.json' }],
    created_by: 'atd-tool-plane',
    created_at: utcNow(),
    version: 1,
    quality_status: result.status === 'pass' ? 'passed' : 'failed',
    ...core,
  };
  const hashable: Record<string, unknown> = { ...report };
  delete hashable['content_hash'];
  delete hashable['created_at'];
  report['content_hash'] = sha256Text(canonicalJson(hashable));

  const reportPath = join(options.runDir, 'artifacts', 'preflight-report-ir.json');
  writeJsonAtomic(reportPath, report);

  return { reportPath, report, result };
}
