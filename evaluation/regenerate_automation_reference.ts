#!/usr/bin/env node
/**
 * 重新计算 AUTO-001 自动化黄金参考中所有相互绑定的哈希。
 *
 * 用法：
 *   node --import tsx evaluation/regenerate_automation_reference.ts --write
 *   node --import tsx evaluation/regenerate_automation_reference.ts --check
 *
 * `--write` 重写参考文件；`--check` 与已提交的参考逐字段比较，
 * 有任何漂移时列出路径并以 1 退出。重新计算只使用工具模块自身的算法：
 * 代码清单经 `sealArtifact`，发布记录沿用 `automation_publish.ts` 的
 * `stripTimestamps` 口径，基线沿用 `automation_baseline.ts` 的
 * `baselineContentHash` 业务字段口径。
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { baselineContentHash } from '../tools/atd/automation_baseline.js';
import {
  canonicalJson,
  isDict,
  loadJson,
  pyJsonDumps,
  sha256File,
  sha256Text,
  writeJsonAtomic,
} from '../tools/atd/common.js';
import { sealArtifact } from '../tools/atd/lifecycle.js';

type Dict = Record<string, any>;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RUN_DIR = join(
  ROOT,
  'evaluation',
  'golden-dataset',
  'reference',
  'AUTO-001',
);
const ARTIFACTS_DIR = 'artifacts';
const PYTEST_INI = 'pytest.ini';

const CODE_MANIFEST = 'code-manifest.json';
const EXECUTION_REPORT = 'execution-report-ir.json';
const REVIEW_REPORT = 'automation-review-report.json';
const PUBLISH_RECORD = 'publish-record-ir.json';
const BASELINE = 'automation-baseline-ir.json';

interface Options {
  mode: 'write' | 'check';
  runDir: string;
}

interface Drift {
  path: string;
  expected: unknown;
  actual: unknown;
}

function parseArgs(argv: string[]): Options {
  let mode: 'write' | 'check' | null = null;
  let runDir = DEFAULT_RUN_DIR;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--write' || arg === '--check') {
      const next = arg === '--write' ? 'write' : 'check';
      if (mode !== null && mode !== next) {
        throw new Error('--write 与 --check 只能选择一个');
      }
      mode = next;
      continue;
    }
    if (arg === '--run-dir' || arg.startsWith('--run-dir=')) {
      const value = arg.includes('=')
        ? arg.slice('--run-dir='.length)
        : argv[++index];
      if (value === undefined) throw new Error('--run-dir 需要一个路径');
      runDir = resolve(value);
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  return { mode: mode ?? 'check', runDir };
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function artifactPath(runDir: string, name: string): string {
  return join(runDir, ARTIFACTS_DIR, name);
}

/** 与 `writeJsonAtomic` 完全一致的序列化，用于比较文件级 sha256。 */
function serialize(value: unknown): string {
  return pyJsonDumps(value, { indent: 2 }) + '\n';
}

function fileHash(path: string, label: string, problems: string[]): string {
  if (!isFile(path)) {
    problems.push(`missing_file: ${label}`);
    return '';
  }
  return sha256File(path);
}

function hexOf(hash: string): string {
  return hash.slice('sha256:'.length);
}

/** 与 `automation_publish.ts` 的 `stripTimestamps` 口径一致。 */
function stripTimestamps(record: Dict): Dict {
  const result: Dict = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'content_hash' || key === 'created_at' || key.endsWith('_at')) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

function declaredOrFileHash(runDir: string, name: string): string {
  const path = artifactPath(runDir, name);
  if (!isFile(path)) return '';
  const data = loadJson(path);
  const declared = data['content_hash'];
  if (typeof declared === 'string' && declared.trim() !== '') return declared;
  return sha256File(path);
}

function latestRunIndex(runs: Dict[]): number {
  if (runs.length === 0) return -1;
  let best = 0;
  let bestKey = String(runs[0]['finished_at'] ?? '');
  for (let index = 1; index < runs.length; index += 1) {
    const key = String(runs[index]['finished_at'] ?? '');
    if (key >= bestKey) {
      best = index;
      bestKey = key;
    }
  }
  return best;
}

function pytestIniArtifact(contentHash: string): Dict {
  // schema `code-manifest.schema.json` 把 `language` 限定为常量 "python"，
  // 因此这里沿用该取值；pytest.ini 仍是 pytest 的配置文本资产。
  return {
    path: PYTEST_INI,
    language: 'python',
    framework: 'pytest',
    content_hash: contentHash,
    generated_by: { agent_id: 'automation-scaffold', run_id: null },
    source_case_ids: [],
    keyword_ids: [],
    dependencies: [],
    status: 'validated',
  };
}

interface RecomputeResult {
  docs: Map<string, Dict>;
  problems: string[];
}

/**
 * 计算六个 JSON 文档应达到的状态。返回值为「文档相对路径 -> 期望文档」，
 * 其中 artifact 文档已经按工具算法重新封口。
 */
function recompute(runDir: string): RecomputeResult {
  const problems: string[] = [];
  const docs = new Map<string, Dict>();

  /* 1. code-manifest ------------------------------------------------ */
  const manifest = clone(loadJson(artifactPath(runDir, CODE_MANIFEST)));
  const codeRoot = resolve(runDir, String(manifest['code_root'] ?? 'workspace/code'));
  if (!Array.isArray(manifest['artifacts'])) {
    problems.push(`${CODE_MANIFEST}: artifacts 必须是数组`);
    manifest['artifacts'] = [];
  }
  const artifacts = manifest['artifacts'] as Dict[];
  for (const entry of artifacts) {
    if (!isDict(entry) || typeof entry['path'] !== 'string') continue;
    entry['content_hash'] = fileHash(
      resolve(codeRoot, entry['path']),
      `code_root/${entry['path']}`,
      problems,
    );
  }
  if (!artifacts.some((entry) => entry['path'] === PYTEST_INI)) {
    const pytestHash = fileHash(join(codeRoot, PYTEST_INI), `code_root/${PYTEST_INI}`, problems);
    if (pytestHash !== '') artifacts.push(pytestIniArtifact(pytestHash));
  }
  sealArtifact(manifest);
  manifest['artifact_id'] = `CMIR-${hexOf(String(manifest['content_hash'])).slice(0, 12)}`;
  docs.set(`${ARTIFACTS_DIR}/${CODE_MANIFEST}`, manifest);

  /* 2. execution-report -------------------------------------------- */
  const execution = clone(loadJson(artifactPath(runDir, EXECUTION_REPORT)));
  const runs = Array.isArray(execution['runs']) ? (execution['runs'] as Dict[]) : [];
  const latest = latestRunIndex(runs);
  if (latest >= 0) {
    runs[latest]['code_manifest_hash'] = manifest['content_hash'];
  } else {
    problems.push(`${EXECUTION_REPORT}: 缺少 runs`);
  }
  sealArtifact(execution);
  docs.set(`${ARTIFACTS_DIR}/${EXECUTION_REPORT}`, execution);

  /* 3. automation-review-report ------------------------------------ */
  const review = clone(loadJson(artifactPath(runDir, REVIEW_REPORT)));
  const planHash = declaredOrFileHash(runDir, 'automation-plan-ir.json');
  if (planHash === '') problems.push('missing_file: artifacts/automation-plan-ir.json');
  review['input_manifest_hash'] = sha256Text(
    canonicalJson({
      code_manifest_hash: manifest['content_hash'],
      execution_report_hash: execution['content_hash'],
      plan_hash: planHash,
    }),
  );
  sealArtifact(review);
  docs.set(`${ARTIFACTS_DIR}/${REVIEW_REPORT}`, review);

  /* 4. publish-record ---------------------------------------------- */
  const record = clone(loadJson(artifactPath(runDir, PUBLISH_RECORD)));
  const targetRoot = resolve(runDir, String(record['target_root'] ?? 'target'));
  const originalFiles = Array.isArray(record['files']) ? (record['files'] as Dict[]) : [];
  const originalByPath = new Map<string, Dict>();
  for (const file of originalFiles) {
    if (isDict(file) && typeof file['path'] === 'string') {
      originalByPath.set(file['path'], file);
    }
  }
  const publishedFiles: Dict[] = [];
  for (const entry of artifacts) {
    if (!isDict(entry) || typeof entry['path'] !== 'string') continue;
    const path = entry['path'];
    const previous = originalByPath.get(path);
    publishedFiles.push({
      kind: typeof previous?.['kind'] === 'string' ? previous['kind'] : 'test_code',
      path,
      source_hash: fileHash(resolve(codeRoot, path), `workspace/code/${path}`, problems),
      target_hash: fileHash(resolve(targetRoot, path), `target/${path}`, problems),
      status: typeof previous?.['status'] === 'string' ? previous['status'] : 'copied',
    });
    originalByPath.delete(path);
  }
  for (const file of originalFiles) {
    if (!isDict(file) || file['kind'] !== 'keyword') continue;
    const path = String(file['path'] ?? '');
    if (path === '') continue;
    publishedFiles.push({
      kind: 'keyword',
      path,
      source_hash: fileHash(resolve(runDir, 'workspace', path), `workspace/${path}`, problems),
      target_hash: fileHash(resolve(targetRoot, path), `target/${path}`, problems),
      status: typeof file['status'] === 'string' ? file['status'] : 'copied',
    });
  }
  record['files'] = publishedFiles;
  const count = (kind: string | null, status: string): number =>
    publishedFiles.filter(
      (file) => (kind === null || file['kind'] === kind) && file['status'] === status,
    ).length;
  record['summary'] = {
    total: publishedFiles.length,
    copied: count(null, 'copied'),
    skipped: count(null, 'skipped'),
    would_copy: count(null, 'would_copy'),
    conflicts: count(null, 'conflict'),
    test_code_copied: count('test_code', 'copied'),
    keyword_copied: count('keyword', 'copied'),
    keyword_skipped: count('keyword', 'skipped'),
    keyword_conflicts: count('keyword', 'conflict'),
  };
  record['content_hash'] = sha256Text(canonicalJson(stripTimestamps(record)));
  docs.set(`${ARTIFACTS_DIR}/${PUBLISH_RECORD}`, record);

  /* 5. automation-baseline ----------------------------------------- */
  const baseline = clone(loadJson(artifactPath(runDir, BASELINE)));
  baseline['code_manifest_hash'] = manifest['content_hash'];
  baseline['publish_record_hash'] = record['content_hash'];
  const baselineFiles = publishedFiles
    .map((file) => ({
      path: file['path'],
      kind: file['kind'],
      target_hash: file['target_hash'],
    }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  baseline['files'] = baselineFiles;
  if (Array.isArray(baseline['source_refs'])) {
    for (const ref of baseline['source_refs'] as Dict[]) {
      if (!isDict(ref)) continue;
      if (ref['artifact_type'] === 'code_manifest') {
        ref['content_hash'] = manifest['content_hash'];
      } else if (ref['artifact_type'] === 'publish_record_ir') {
        ref['content_hash'] = record['content_hash'];
      }
    }
  }
  baseline['content_hash'] = baselineContentHash(baseline);
  baseline['artifact_id'] = `ABIR-${hexOf(String(baseline['content_hash'])).slice(0, 12)}`;
  docs.set(`${ARTIFACTS_DIR}/${BASELINE}`, baseline);

  /* 6. manifest.json ----------------------------------------------- */
  const runManifest = clone(loadJson(join(runDir, 'manifest.json')));
  if (Array.isArray(runManifest['artifacts'])) {
    for (const entry of runManifest['artifacts'] as Dict[]) {
      if (!isDict(entry) || typeof entry['path'] !== 'string') continue;
      const expected = docs.get(entry['path']);
      entry['sha256'] =
        expected === undefined
          ? fileHash(join(runDir, entry['path']), entry['path'], problems)
          : sha256Text(serialize(expected));
    }
  } else {
    problems.push('manifest.json: artifacts 必须是数组');
  }
  docs.set('manifest.json', runManifest);

  return { docs, problems };
}

function deepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function collectDrift(
  expected: unknown,
  actual: unknown,
  path: string,
  drifts: Drift[],
): void {
  if (deepEqual(expected, actual)) return;
  if (isDict(expected) && isDict(actual)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of keys) {
      collectDrift(expected[key], actual[key], `${path}/${key}`, drifts);
    }
    return;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const length = Math.max(expected.length, actual.length);
    for (let index = 0; index < length; index += 1) {
      collectDrift(expected[index], actual[index], `${path}/${index}`, drifts);
    }
    return;
  }
  drifts.push({ path: path === '' ? '/' : path, expected, actual });
}

function main(): number {
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (!existsSync(options.runDir)) {
    process.stderr.write(`run 目录不存在：${options.runDir}\n`);
    return 1;
  }

  let result: RecomputeResult;
  try {
    result = recompute(options.runDir);
  } catch (error) {
    process.stderr.write(
      `重新计算失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
  if (result.problems.length > 0) {
    process.stdout.write(
      JSON.stringify(
        { status: 'fail', mode: options.mode, problems: result.problems },
        null,
        2,
      ) + '\n',
    );
    return 1;
  }

  if (options.mode === 'write') {
    for (const [relative, document] of result.docs) {
      writeJsonAtomic(join(options.runDir, relative), document);
    }
    process.stdout.write(
      JSON.stringify(
        {
          status: 'pass',
          mode: 'write',
          run_dir: options.runDir,
          written: [...result.docs.keys()],
        },
        null,
        2,
      ) + '\n',
    );
    return 0;
  }

  const drifts: Drift[] = [];
  for (const [relative, expected] of result.docs) {
    const path = join(options.runDir, relative);
    if (!isFile(path)) {
      drifts.push({ path: relative, expected: '<document>', actual: '<missing>' });
      continue;
    }
    let actual: unknown;
    try {
      actual = loadJson(path);
    } catch {
      drifts.push({ path: relative, expected: '<document>', actual: '<invalid json>' });
      continue;
    }
    collectDrift(expected, actual, relative, drifts);
  }

  process.stdout.write(
    JSON.stringify(
      {
        status: drifts.length === 0 ? 'pass' : 'fail',
        mode: 'check',
        run_dir: options.runDir,
        drift: drifts,
      },
      null,
      2,
    ) + '\n',
  );
  return drifts.length === 0 ? 0 : 1;
}

process.exitCode = main();
