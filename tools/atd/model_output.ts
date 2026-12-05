/** 在工具平面接收之前，校验模型/代理返回的 JSON（TypeScript 版）。 */
import { join } from 'node:path';

import { loadJson, pyRepr, repoRoot, ValueError } from './common.js';
import { schemaForArtifact, validateArtifact } from './validate.js';

export const SCHEMAS_DIR = join(repoRoot(), 'schemas');

export interface ModelOutputResult {
  status: 'pass' | 'fail';
  artifact_type: string | null;
  file: string;
  errors: string[];
}

export function validateModelOutput(
  path: string,
  artifactType: string | null = null,
): ModelOutputResult {
  const errors: string[] = [];
  let data: Record<string, unknown>;
  try {
    data = loadJson(path);
  } catch (error) {
    return {
      status: 'fail',
      artifact_type: artifactType,
      file: path,
      errors: [
        `JSON 无效：${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
    };
  }

  const resolvedType = artifactType || (data['artifact_type'] as string | undefined) || null;
  if (!resolvedType) {
    errors.push('缺少 artifact_type');
  } else {
    let schemaPath: string | null = null;
    try {
      schemaPath = schemaForArtifact(String(resolvedType), SCHEMAS_DIR);
    } catch (error) {
      if (error instanceof ValueError) {
        errors.push(error.message);
      } else {
        throw error;
      }
    }
    if (schemaPath !== null) {
      errors.push(...validateArtifact(data, schemaPath, SCHEMAS_DIR));
    }
  }

  const status = data['status'];
  if (status !== 'draft') {
    const actual = status === undefined ? null : status;
    errors.push(`模型输出必须使用 status 'draft'，实际为 ${pyRepr(actual)}`);
  }

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    artifact_type: resolvedType,
    file: path,
    errors,
  };
}
