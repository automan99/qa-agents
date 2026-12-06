/** 基于 `automation-change-set` 计算增量自动化计划。
 *
 * 只把新增/变更用例对应的计划项与受影响代码带入新计划；未变更用例的代码
 * 以基线 `code-manifest` 的哈希保留，移除用例的代码进入 `removed_code`。
 * 相同输入产生相同的计划与哈希，不执行测试，也不生成代码。
 */
import { existsSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';

import { buildAutomationChangeSet } from './automation_change.js';
import {
  seedPreservedCode,
  seedRunManifestFromBaseline,
} from './automation_seed.js';
import {
  ValueError,
  loadJson,
  pyJsonDumps,
  sha256Text,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import { isWithin } from './security.js';

type Dict = Record<string, unknown>;

export interface PlanIncrementalAutomationOptions {
  runDir: string;
  baselineDir: string;
  /** 默认 `<runDir>/artifacts/automation-change-set.json`；缺失时构建。 */
  changeSetPath?: string;
  /** 默认 `<runDir>/workspace/code`，必须位于 runDir 内。 */
  codeRoot?: string;
}

export interface PlanIncrementalAutomationResult {
  planPath: string;
  plan: Record<string, unknown>;
}

const AGENT_ID = 'automation-incremental';

const PLAN_RELATIVE_PATH = join(
  'artifacts',
  'automation-plan-incremental-ir.json',
);
const DEFAULT_CHANGE_SET_RELATIVE_PATH = join(
  'artifacts',
  'automation-change-set.json',
);

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asDictArray(value: unknown): Dict[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDict);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function relativePosix(root: string, target: string): string {
  const rel = relative(resolve(root), resolve(target));
  if (rel === '') return '.';
  return rel.split(sep).join('/');
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/** case_id -> 计划项。 */
function indexPlanItems(plan: Dict): Map<string, Dict> {
  const byCase = new Map<string, Dict>();
  for (const item of asDictArray(plan['items'])) {
    const caseId = nonEmptyString(item['case_id']);
    if (caseId !== null) byCase.set(caseId, item);
  }
  return byCase;
}

/** path -> content_hash，用于检测未变更用例的代码漂移。 */
function indexManifestHashes(manifest: Dict): Map<string, string | null> {
  const hashes = new Map<string, string | null>();
  for (const artifact of asDictArray(manifest['artifacts'])) {
    const path = nonEmptyString(artifact['path']);
    if (path === null) continue;
    hashes.set(path, nonEmptyString(artifact['content_hash']));
  }
  return hashes;
}

function compareByCaseId(left: Dict, right: Dict): number {
  const leftKey = `${str(left['case_id'])}\u0000${str(left['code_artifact'])}`;
  const rightKey = `${str(right['case_id'])}\u0000${str(right['code_artifact'])}`;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

function compareByShardId(left: Dict, right: Dict): number {
  const leftKey = str(left['shard_id']);
  const rightKey = str(right['shard_id']);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

export function planIncrementalAutomation(
  options: PlanIncrementalAutomationOptions,
): PlanIncrementalAutomationResult {
  const runDir = resolve(options.runDir);
  const baselineDir = resolve(options.baselineDir);
  const codeRoot = resolve(
    options.codeRoot ?? join(runDir, 'workspace', 'code'),
  );
  if (!isWithin(runDir, codeRoot)) {
    throw new ValueError(`codeRoot 必须位于 runDir 内：${codeRoot}`);
  }

  // ---- 计划与代码清单 ----
  const planPath = join(runDir, 'artifacts', 'automation-plan-ir.json');
  const plan = loadJson(planPath);

  const baselinePlan = loadJson(
    join(baselineDir, 'artifacts', 'automation-plan-ir.json'),
  );
  const baselineManifest = loadJson(
    join(baselineDir, 'artifacts', 'code-manifest.json'),
  );
  // 生产种子：fresh init-run 没有 run-local 清单，先从封存基线复制。必须在
  // 构建变更集与计算 runHashes 之前完成，否则变更集构建和未变用例判定都会
  // 缺少本次运行的代码清单。
  const runManifest = seedRunManifestFromBaseline(runDir, baselineDir);

  // ---- 变更集：优先读取，缺失时按基线/新运行构建 ----
  const requestedChangeSetPath =
    options.changeSetPath !== undefined
      ? resolve(runDir, options.changeSetPath)
      : join(runDir, DEFAULT_CHANGE_SET_RELATIVE_PATH);
  let changeSetPath = requestedChangeSetPath;
  let changeSet: Dict;
  if (existsSync(changeSetPath)) {
    changeSet = loadJson(changeSetPath);
  } else {
    const built = buildAutomationChangeSet({ baselineDir, runDir });
    changeSetPath = built.changeSetPath;
    changeSet = built.changeSet;
  }

  const cases = isDict(changeSet['cases']) ? changeSet['cases'] : {};
  const added = sortedUnique(asStringArray(cases['added']));
  const changed = sortedUnique(asStringArray(cases['changed']));
  const unchanged = sortedUnique(asStringArray(cases['unchanged']));

  const code = isDict(changeSet['code']) ? changeSet['code'] : {};
  const removedCode = sortedUnique(asStringArray(code['removed']));

  const runItems = indexPlanItems(plan);
  const baselineItems = indexPlanItems(baselinePlan);
  const baselineHashes = indexManifestHashes(baselineManifest);
  const runHashes = indexManifestHashes(runManifest);

  // ---- 受影响用例与保留项 ----
  const affectedCases = new Set<string>([...added, ...changed]);
  const preserved: Dict[] = [];

  for (const caseId of unchanged) {
    const item = runItems.get(caseId) ?? baselineItems.get(caseId);
    const artifact = item ? nonEmptyString(item['code_artifact']) : null;
    if (artifact === null) continue;

    const baselineHash = baselineHashes.get(artifact) ?? null;
    if (baselineHash === null) continue;

    const newHash = runHashes.get(artifact) ?? null;
    if (newHash !== baselineHash) {
      // 用例语义未变但代码哈希漂移：防御性地转为受影响，后续按新计划重新生成。
      affectedCases.add(caseId);
      continue;
    }

    preserved.push({
      case_id: caseId,
      code_artifact: artifact,
      content_hash: baselineHash,
    });
  }

  const affectedCaseIds = [...affectedCases].sort();
  const affectedSet = new Set(affectedCaseIds);
  const affectedItems = asDictArray(plan['items'])
    .filter((item) => affectedSet.has(str(item['case_id'])))
    .sort(compareByCaseId);

  // 只带出受影响用例所在的分片，并裁掉无关用例。
  const shards: Dict[] = [];
  for (const shard of asDictArray(plan['shards'])) {
    const caseIds = asStringArray(shard['case_ids'])
      .filter((caseId) => affectedSet.has(caseId))
      .sort();
    if (caseIds.length === 0) continue;
    shards.push({ ...shard, case_ids: caseIds });
  }
  shards.sort(compareByShardId);

  preserved.sort(compareByCaseId);

  // 生产种子：把保留用例与未映射代码资产（如 conftest.py）从基线复制进本次
  // 运行。E-C-G1 会按运行清单比对全部 unaffected 文件的磁盘哈希，因此不能只
  // 复制与用例绑定的文件；受影响文件由脚手架重写，移除文件由脚手架删除。
  const affectedArtifacts = new Set(
    affectedItems
      .map((item) => nonEmptyString(item['code_artifact']))
      .filter((artifact): artifact is string => artifact !== null),
  );
  const removedArtifacts = new Set(removedCode);
  const seedEntries: Dict[] = [...preserved];
  const seededArtifacts = new Set(
    preserved
      .map((entry) => nonEmptyString(entry['code_artifact']))
      .filter((artifact): artifact is string => artifact !== null),
  );
  for (const artifact of asDictArray(baselineManifest['artifacts'])) {
    const path = nonEmptyString(artifact['path']);
    if (
      path === null ||
      seededArtifacts.has(path) ||
      affectedArtifacts.has(path) ||
      removedArtifacts.has(path)
    ) {
      continue;
    }
    seedEntries.push({
      code_artifact: path,
      content_hash: nonEmptyString(artifact['content_hash']),
    });
  }
  seedPreservedCode(runDir, baselineDir, codeRoot, seedEntries);

  const affectedCodeCount = sortedUnique(
    affectedItems
      .map((item) => nonEmptyString(item['code_artifact']))
      .filter((artifact): artifact is string => artifact !== null),
  ).length;

  const summary = {
    affected_cases: affectedCaseIds.length,
    preserved_cases: preserved.length,
    removed_code: removedCode.length,
    affected_code: affectedCodeCount,
  };

  const changeSetRelative = relativePosix(runDir, changeSetPath);
  const codeRootRelative = relativePosix(runDir, codeRoot);

  // content_hash 只覆盖确定性内容，排除自身哈希、创建时间与时间戳。
  const core: Dict = {
    baseline_dir: baselineDir,
    change_set: changeSetRelative,
    code_root: codeRootRelative,
    affected_case_ids: affectedCaseIds,
    items: affectedItems,
    preserved,
    removed_code: removedCode,
    shards,
    summary,
  };
  const contentHash = sha256Text(pyJsonDumps(core, { sortKeys: true }));
  const artifactId = `APIIR-${contentHash.slice(
    'sha256:'.length,
    'sha256:'.length + 12,
  )}`;

  const projectId =
    nonEmptyString(plan['project_id']) ??
    nonEmptyString(changeSet['project_id']) ??
    'unknown';
  const taskId =
    nonEmptyString(plan['task_id']) ??
    nonEmptyString(changeSet['task_id']) ??
    (basename(runDir) || 'automation');

  const sourceRefs: Dict[] = [
    {
      artifact_type: 'automation_plan_ir',
      path: 'artifacts/automation-plan-ir.json',
      content_hash: nonEmptyString(plan['content_hash']),
    },
    {
      artifact_type: 'automation_change_set',
      path: changeSetRelative,
      content_hash: nonEmptyString(changeSet['content_hash']),
    },
    {
      artifact_type: 'code_manifest',
      path: 'artifacts/code-manifest.json',
      content_hash: nonEmptyString(runManifest['content_hash']),
    },
  ];
  sourceRefs.sort((left, right) => {
    const leftKey = `${str(left['artifact_type'])}\u0000${str(left['path'])}`;
    const rightKey = `${str(right['artifact_type'])}\u0000${str(right['path'])}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });

  const incrementalPlan: Dict = {
    artifact_id: artifactId,
    artifact_type: 'automation_plan_incremental_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: sourceRefs,
    created_by: AGENT_ID,
    created_at: utcNow(),
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    ...core,
  };

  const incrementalPlanPath = join(runDir, PLAN_RELATIVE_PATH);
  writeJsonAtomic(incrementalPlanPath, incrementalPlan);

  return { planPath: incrementalPlanPath, plan: incrementalPlan };
}

export const plan_incremental_automation = planIncrementalAutomation;
