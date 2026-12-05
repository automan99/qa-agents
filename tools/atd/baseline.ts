/** 不可变基线的发布与比较。 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { basename, join } from 'node:path';

import {
  canonicalJson,
  loadJson,
  pyRepr,
  sha256File,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { sealArtifact } from './lifecycle.js';

type Obj = Record<string, any>;

export class FileExistsError extends Error {
  readonly code = 'EEXIST';

  constructor(message: string) {
    super(message);
    this.name = 'FileExistsError';
  }
}

export const ANCILLARY = new Set([
  'module-groups.json',
  'module-plan.json',
  'assembly-narrative.json',
]);

function relativePosix(root: string, target: string): string {
  let relative = target.slice(root.length);
  while (relative.startsWith('/') || relative.startsWith('\\')) {
    relative = relative.slice(1);
  }
  return relative.split('\\').join('/');
}

function walkFiles(root: string): string[] {
  const files: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  return files.sort();
}

export function publish_baseline(
  runDir: string,
  baselineDir: string,
  requiredGate?: string | null,
): string {
  if (existsSync(baselineDir)) {
    throw new FileExistsError(`基线已存在：${baselineDir}`);
  }

  if (requiredGate) {
    const gatePath = join(runDir, 'gates', `${requiredGate}.json`);
    if (!existsSync(gatePath)) {
      throw new ValueError(`缺少必需的门禁结果：${requiredGate}`);
    }
    const gate = loadJson(gatePath);
    if (gate['status'] !== 'pass') {
      throw new ValueError(
        `必需的门禁 ${requiredGate} 结果为 ${pyRepr(gate['status'])}，不是 'pass'`,
      );
    }
  }

  mkdirSync(baselineDir, { recursive: true });

  const artifactsSource = join(runDir, 'artifacts');
  if (existsSync(artifactsSource)) {
    const artifactsTarget = join(baselineDir, 'artifacts');
    mkdirSync(artifactsTarget);
    const names = readdirSync(artifactsSource)
      .filter((name) => name.endsWith('.json'))
      .sort();
    for (const name of names) {
      if (ANCILLARY.has(name)) continue;
      const path = join(artifactsSource, name);
      let data: Obj;
      try {
        data = loadJson(path);
      } catch {
        continue;
      }
      if (data['artifact_type']) {
        data['status'] = 'published';
        sealArtifact(data);
        writeJsonAtomic(join(artifactsTarget, name), data);
      } else if (name === 'traceability.json') {
        copyFileSync(path, join(artifactsTarget, name));
      }
    }
  }

  const finalSource = join(runDir, 'final');
  if (existsSync(finalSource)) {
    cpSync(finalSource, join(baselineDir, 'final'), { recursive: true });
  }

  const files: Obj[] = [];
  for (const path of walkFiles(baselineDir)) {
    if (basename(path) === 'manifest.json') continue;
    const relative = relativePosix(baselineDir, path);
    files.push({ path: relative, sha256: sha256File(path) });
  }

  writeJsonAtomic(join(baselineDir, 'manifest.json'), {
    baseline_id: basename(baselineDir),
    source_run: String(runDir),
    created_at: utcNow(),
    files,
  });
  return baselineDir;
}

function _relativeHashes(root: string): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const path of walkFiles(root)) {
    if (basename(path) === 'manifest.json') continue;
    hashes[relativePosix(root, path)] = sha256File(path);
  }
  return hashes;
}

function _canonical(value: unknown): string {
  return canonicalJson(value);
}

function _cases(root: string): Record<string, Obj> {
  const path = join(root, 'artifacts', 'test-case-ir.json');
  if (!existsSync(path) || !statSync(path).isFile()) return {};
  const data = loadJson(path);
  const result: Record<string, Obj> = {};
  for (const testCase of Array.isArray(data['test_cases']) ? data['test_cases'] : []) {
    if (isObj(testCase) && testCase['case_id']) {
      result[String(testCase['case_id'])] = testCase;
    }
  }
  return result;
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function compare_baseline_cases(oldRoot: string, newRoot: string): Obj {
  const oldCases = _cases(oldRoot);
  const newCases = _cases(newRoot);

  const unchanged: string[] = [];
  const modified: string[] = [];
  const common = Object.keys(oldCases)
    .filter((caseId) => caseId in newCases)
    .sort();
  for (const caseId of common) {
    if (_canonical(oldCases[caseId]) === _canonical(newCases[caseId])) {
      unchanged.push(caseId);
    } else {
      modified.push(caseId);
    }
  }

  return {
    unchanged,
    modified,
    added: Object.keys(newCases)
      .filter((caseId) => !(caseId in oldCases))
      .sort(),
    removed: Object.keys(oldCases)
      .filter((caseId) => !(caseId in newCases))
      .sort(),
  };
}

export function compare_baselines(oldRoot: string, newRoot: string): Obj {
  const oldHashes = _relativeHashes(oldRoot);
  const newHashes = _relativeHashes(newRoot);

  const unchanged: string[] = [];
  const modified: string[] = [];
  const common = Object.keys(oldHashes)
    .filter((path) => path in newHashes)
    .sort();
  for (const path of common) {
    if (oldHashes[path] === newHashes[path]) {
      unchanged.push(path);
    } else {
      modified.push(path);
    }
  }

  return {
    unchanged,
    modified,
    added: Object.keys(newHashes)
      .filter((path) => !(path in oldHashes))
      .sort(),
    removed: Object.keys(oldHashes)
      .filter((path) => !(path in newHashes))
      .sort(),
    cases: compare_baseline_cases(oldRoot, newRoot),
  };
}

export const publishBaseline = publish_baseline;
export const compareBaselineCases = compare_baseline_cases;
export const compareBaselines = compare_baselines;
