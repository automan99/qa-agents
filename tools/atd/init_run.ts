/** 创建确定性运行目录和输入清单。 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  sha256File,
  utcNow,
  validateIdentifier,
  writeJsonAtomic,
} from './common.js';
import { loadVersions } from './versions.js';
import { ensureProjectHitlConfig } from './hitl_config.js';

export const DEFAULT_PHASES = [
  'A1', 'A2', 'A3', 'A4', 'A4.5', 'A5', 'A5.5', 'A6', 'A7', 'A7.5',
  'A8', 'A9',
];

export const CHANGE_PHASES = [
  'C1', 'C2', 'C3', 'C3.5', 'C4', 'C5', 'C5B', 'C6', 'C6B', 'C7',
];

export function defaultRunId(): string {
  const now = new Date();
  const iso = now.toISOString();
  const stamp = iso.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return 'RUN-' + stamp;
}

function fileExistsError(message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code: 'EEXIST' });
}

function notFoundError(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(path), { code: 'ENOENT' });
}

export function initRun(
  root: string,
  projectId: string,
  runId: string | null | undefined,
  docs: string[],
  dag = 'first-design',
): string {
  if (dag !== 'first-design' && dag !== 'change') {
    throw new Error(`不支持的 dag：${dag}`);
  }
  const validatedRunId = validateIdentifier(runId || defaultRunId(), 'run_id');
  const validatedProjectId = validateIdentifier(projectId, 'project_id');
  const versions = loadVersions();
  const runDir = join(root, 'projects', validatedProjectId, 'runs', validatedRunId);
  if (existsSync(runDir)) {
    throw fileExistsError(`运行目录已存在：${runDir}`);
  }

  for (const subdir of ['artifacts', 'gates', 'logs', 'final', 'inputs']) {
    mkdirSync(join(runDir, subdir), { recursive: true });
  }

  const inputs: Array<Record<string, unknown>> = [];
  for (const doc of docs) {
    if (!existsSync(doc) || !statSync(doc).isFile()) {
      throw notFoundError(doc);
    }
    inputs.push({
      path: doc,
      name: doc.slice(doc.lastIndexOf('/') + 1),
      size: statSync(doc).size,
      sha256: sha256File(doc),
    });
  }

  writeJsonAtomic(join(runDir, 'inputs', 'manifest.json'), {
    run_id: validatedRunId,
    project_id: validatedProjectId,
    documents: inputs,
    created_at: utcNow(),
  });

  const phases: Record<string, { status: string }> = {};
  for (const phase of dag === 'change' ? CHANGE_PHASES : DEFAULT_PHASES) {
    phases[phase] = { status: 'pending' };
  }

  const hitl = ensureProjectHitlConfig(root, validatedProjectId);

  const run = {
    run_id: validatedRunId,
    project_id: validatedProjectId,
    task_id: validatedRunId,
    dag,
    state: 'running',
    created_at: utcNow(),
    schema_version: versions['core_schema_version'] ?? '1.0',
    tool_contract_version: versions['tool_contract_version'] ?? '1.0',
    coverage_profile: 'obligation-v1',
    hitl: {
      ...hitl.config,
      source: 'project',
      config_version: 1,
      snapshot_at: utcNow(),
    },
    inputs,
    phases,
    artifacts: [],
    gates: {},
  };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}
