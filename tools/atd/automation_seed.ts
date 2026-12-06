/**
 * 增量运行的生产种子。
 *
 * fresh `init-run` 的增量运行没有 run-local 代码与 `code-manifest.json`，而
 * `automation-change-set` / `plan-incremental-automation` 都必须读取运行清单
 * 才能判定保留用例。这里从已封存基线复制清单与保留用例代码，替代测试或
 * 操作者手工 `fs.cp`。种子只读基线，不修改基线；已有 run-local 清单时不覆盖。
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { loadJson, sha256File, ValueError, writeJsonAtomic } from './common.js';
import { safeJoinWithin } from './security.js';

type Dict = Record<string, unknown>;

/** 封存基线固定把代码放在 `<baselineDir>/workspace/code`。 */
export const BASELINE_CODE_DIR = join('workspace', 'code');

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * 增量运行没有 run-local 代码清单时，从已封存基线复制清单。
 *
 * 必须在构建变更集与计算代码哈希之前调用；否则未变用例会被误判为代码漂移。
 */
export function seedRunManifestFromBaseline(
  runDir: string,
  baselineDir: string,
): Dict {
  const runManifestPath = join(runDir, 'artifacts', 'code-manifest.json');
  if (existsSync(runManifestPath)) {
    return loadJson(runManifestPath);
  }
  const baselineManifestPath = join(
    baselineDir,
    'artifacts',
    'code-manifest.json',
  );
  if (!isFile(baselineManifestPath)) {
    throw new ValueError(`增量种子需要基线代码清单：${baselineManifestPath}`);
  }
  const manifest = loadJson(baselineManifestPath);
  writeJsonAtomic(runManifestPath, manifest);
  return manifest;
}

/**
 * 把基线中保留/未映射的代码复制到 run-local codeRoot。
 *
 * 传入的是计划判定为 unaffected 的文件（未变用例代码与 conftest.py 等未映射
 * 资产）；受影响文件由增量脚手架重写，移除文件由脚手架删除。目标已存在时
 * 必须哈希一致，否则拒绝覆盖（不破坏已有工作区）。
 */
export function seedPreservedCode(
  runDir: string,
  baselineDir: string,
  codeRoot: string,
  preserved: Dict[],
): void {
  const baselineCodeRoot = join(baselineDir, BASELINE_CODE_DIR);
  for (const entry of preserved) {
    const artifact = nonEmptyString(entry['code_artifact']);
    if (artifact === null) continue;
    const expected = nonEmptyString(entry['content_hash']);
    const source = safeJoinWithin(baselineCodeRoot, artifact);
    if (!isFile(source)) {
      throw new ValueError(`基线缺少保留代码文件：${artifact}`);
    }
    const sourceHash = sha256File(source);
    if (expected !== null && sourceHash !== expected) {
      throw new ValueError(`基线保留代码哈希不匹配：${artifact}`);
    }
    const target = safeJoinWithin(codeRoot, artifact);
    // 已有文件一律不覆盖：种子只补齐缺失的未受影响代码，保留调用方对 conftest
    // 等文件的自定义修改。
    if (existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}
