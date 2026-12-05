import { stat } from 'node:fs/promises';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { listCases, normalizeCaseKey } from './cases.js';
import { readPreview } from './files.js';
import { resolveProductFile } from './paths.js';
import type {
  ProductScriptLink,
  ProductScriptSummary,
  ProductScriptView,
} from './types.js';
import { walkFiles } from './walk.js';

function basename(path: string): string {
  return path.split('/').pop() ?? path;
}

function isTestScript(name: string): boolean {
  return name.startsWith('test_') && name.endsWith('.py');
}

export async function listScripts(
  config: ConsoleConfig,
  requirement: string,
): Promise<ProductScriptSummary[]> {
  const files = await walkFiles(
    config.productRoot,
    `${config.productDirs.cases}/${requirement}`,
    { extensions: ['.py'] },
  );
  const cases = (await listCases(config, requirement)).items;
  const codeByKey = new Map<string, string>();
  for (const item of cases) {
    if (item.caseCode !== null) {
      codeByKey.set(normalizeCaseKey(item.caseCode), item.caseCode);
    }
  }

  const scripts: ProductScriptSummary[] = [];
  for (const file of files) {
    const name = basename(file.path);
    if (!isTestScript(name)) {
      continue;
    }
    const key = normalizeCaseKey(name.slice('test_'.length, -'.py'.length));
    const caseCode = codeByKey.get(key);
    scripts.push({
      path: file.path,
      size: file.size,
      modifiedAt: file.modifiedAt,
      linkedCaseIds: caseCode === undefined ? [] : [caseCode],
      inferred: true,
    });
  }
  return scripts;
}

export async function readScript(
  config: ConsoleConfig,
  requirement: string,
  file: string,
): Promise<ProductScriptView> {
  const prefix = `${config.productDirs.cases}/${requirement}/`;
  if (!file.startsWith(prefix) || !isTestScript(basename(file))) {
    throw new HttpError(400, 'invalid_path', 'invalid script path');
  }
  const absolute = await resolveProductFile(config.productRoot, file);
  const info = await stat(absolute);
  const preview = await readPreview(absolute, info.size);
  const scripts = await listScripts(config, requirement);
  const summary = scripts.find((item) => item.path === file);
  return {
    path: file,
    size: info.size,
    modifiedAt: info.mtime.toISOString(),
    linkedCaseIds: summary?.linkedCaseIds ?? [],
    inferred: true,
    ...preview,
  };
}

export async function findScriptForCase(
  config: ConsoleConfig,
  requirement: string,
  caseCode: string | null,
): Promise<ProductScriptLink | null> {
  if (caseCode === null) {
    return null;
  }
  const scripts = await listScripts(config, requirement);
  const match = scripts.find((item) => item.linkedCaseIds.includes(caseCode));
  return match === undefined
    ? null
    : { path: match.path, inferred: true };
}
