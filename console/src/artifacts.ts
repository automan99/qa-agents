import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './errors.js';
import { safeJoin } from './paths.js';

export interface ArtifactEntry {
  key: string;
  file: string;
  artifactType: string;
  size: number;
  modifiedAt: string;
  artifactId?: string;
}

const NAME_TYPES: Array<[RegExp, string]> = [
  [/^requirement-ir\.json$/, 'requirement_ir'],
  [/^business-rule-ir\.json$/, 'business_rule_ir'],
  [/^requirement-quality-report\.json$/, 'requirement_quality_report'],
  [/^conflict-ir\.json$/, 'conflict_ir'],
  [/^experience-context\.json$/, 'experience_context'],
  [/^method-selection\.json$/, 'method_selection'],
  [/^strategy-ir\.json$/, 'strategy_ir'],
  [/^test-model-ir\.json$/, 'test_model_ir'],
  [/^test-point-ir\.json$/, 'test_point_ir'],
  [/^test-case-ir\.json$/, 'test_case_ir'],
  [/^risk-ir\.json$/, 'risk_ir'],
  [/^review-report\.json$/, 'review_report'],
  [/^traceability\.json$/, 'traceability'],
  [/^module-plan\.json$/, 'module_plan'],
  [/^module-groups\.json$/, 'module_groups'],
  [/^module-progress\.json$/, 'module_progress'],
  [/^change-ir\.json$/, 'change_ir'],
  [/^change-set\.json$/, 'change_set'],
  [/^impact-ir\.json$/, 'impact_ir'],
  [/^regression-report\.json$/, 'regression_report'],
  [/^unaffected-verification\.json$/, 'unaffected_verification'],
  [/^assembly-narrative\.json$/, 'assembly_narrative'],
  [/^document-ir-.*\.json$/, 'document_ir'],
  [/^interface-ir-.*\.json$/, 'interface_ir'],
];

export function inferArtifactType(filename: string, data?: unknown): string {
  if (
    data &&
    typeof data === 'object' &&
    typeof (data as Record<string, unknown>).artifact_type === 'string'
  ) {
    return (data as Record<string, unknown>).artifact_type as string;
  }
  if (filename.startsWith('cases/') && filename.endsWith('.json')) {
    return 'test_case_ir';
  }
  const base = filename.split('/').pop() ?? filename;
  for (const [pattern, type] of NAME_TYPES) {
    if (pattern.test(base)) {
      return type;
    }
  }
  return 'unknown';
}

async function walk(
  directory: string,
  prefix: string,
  entries: ArtifactEntry[],
): Promise<void> {
  let dirents: Dirent[];
  try {
    dirents = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  dirents.sort((a, b) => a.name.localeCompare(b.name));
  for (const dirent of dirents) {
    if (dirent.name.startsWith('.')) {
      continue;
    }
    const file = join(directory, dirent.name);
    if (dirent.isDirectory()) {
      await walk(file, `${prefix}${dirent.name}/`, entries);
      continue;
    }
    if (!dirent.name.endsWith('.json')) {
      continue;
    }
    const key = `${prefix}${dirent.name}`;
    try {
      const [text, info] = await Promise.all([
        readFile(file, 'utf8'),
        stat(file),
      ]);
      const data: unknown = JSON.parse(text);
      const entry: ArtifactEntry = {
        key,
        file: key,
        artifactType: inferArtifactType(key, data),
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      };
      if (
        data &&
        typeof data === 'object' &&
        typeof (data as Record<string, unknown>).artifact_id === 'string'
      ) {
        entry.artifactId = (data as Record<string, unknown>).artifact_id as string;
      }
      entries.push(entry);
    } catch {
      continue;
    }
  }
}

export async function listArtifacts(runDir: string): Promise<ArtifactEntry[]> {
  const entries: ArtifactEntry[] = [];
  await walk(join(runDir, 'artifacts'), '', entries);
  entries.sort((a, b) => a.key.localeCompare(b.key));
  return entries;
}

export async function readArtifact(
  runDir: string,
  key: string,
): Promise<{ key: string; artifactType: string; data: unknown }> {
  if (
    !key ||
    !key.endsWith('.json') ||
    key.startsWith('/') ||
    key.split('/').includes('..')
  ) {
    throw new HttpError(400, 'invalid_path', 'invalid artifact key');
  }
  const file = safeJoin(runDir, 'artifacts', ...key.split('/'));
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new HttpError(404, 'artifact_not_found', `artifact not found: ${key}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(422, 'invalid_artifact', `invalid artifact: ${key}`);
  }
  return { key, artifactType: inferArtifactType(key, data), data };
}
