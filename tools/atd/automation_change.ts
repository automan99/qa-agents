/** 计算已发布基线与新运行之间的确定性自动化变更集。
 *
 * 输入是基线目录与新运行目录下的 `test-case-ir`、`automation-plan-ir` 与
 * `code-manifest`；输出写入新运行的 `artifacts/automation-change-set.json`。
 * 本模块只做静态比较，不重新生成代码。相同输入产生相同变更集与哈希。
 */
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { seedRunManifestFromBaseline } from './automation_seed.js';
import {
  canonicalJson,
  loadJson,
  pyJsonDumps,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';

type Dict = Record<string, unknown>;

export interface AutomationChangeOptions {
  baselineDir: string;
  runDir: string;
}

export interface AutomationChangeResult {
  changeSetPath: string;
  changeSet: Record<string, unknown>;
}

const AGENT_ID = 'automation-change';

/** 比较语义时忽略的易变字段：它们不应单独构成用例变更。 */
const VOLATILE_CASE_FIELDS = [
  'status',
  'version',
  'change_status',
  'content_hash',
  'quality_status',
  'transition_history',
];

const CHANGE_SET_RELATIVE_PATH = join('artifacts', 'automation-change-set.json');

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asDictArray(value: unknown): Dict[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDict);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function artifactPath(rootDir: string, name: string): string {
  return join(rootDir, 'artifacts', name);
}

/** 读取必需产物；缺失时抛出带中文消息的 ValueError，绝不静默视为空。 */
function requireArtifact(rootDir: string, name: string, label: string): Dict {
  const path = artifactPath(rootDir, name);
  if (!existsSync(path)) {
    throw new ValueError(`缺少${label}产物：${path}`);
  }
  return loadJson(path);
}

/** 对用例做语义哈希：深拷贝后移除易变字段，再规范化并求 sha256。 */
function semanticCaseHash(testCase: Dict): string {
  const copy = JSON.parse(JSON.stringify(testCase)) as Dict;
  for (const field of VOLATILE_CASE_FIELDS) {
    delete copy[field];
  }
  return sha256Text(canonicalJson(copy));
}

function indexCases(caseIr: Dict): Map<string, Dict> {
  const cases = new Map<string, Dict>();
  for (const testCase of asDictArray(caseIr['test_cases'])) {
    const caseId = nonEmptyString(testCase['case_id']);
    if (caseId !== null) cases.set(caseId, testCase);
  }
  return cases;
}

/** 从计划项建立 case_id -> code_artifact 映射；缺失映射的用例不进入。 */
function indexPlanArtifacts(plan: Dict): Map<string, string> {
  const byCase = new Map<string, string>();
  for (const item of asDictArray(plan['items'])) {
    const caseId = nonEmptyString(item['case_id']);
    const artifact = nonEmptyString(item['code_artifact']);
    if (caseId !== null && artifact !== null) byCase.set(caseId, artifact);
  }
  return byCase;
}

/** 从代码清单建立 path -> content_hash 映射。 */
function indexManifestHashes(manifest: Dict): Map<string, string | null> {
  const hashes = new Map<string, string | null>();
  for (const artifact of asDictArray(manifest['artifacts'])) {
    const path = nonEmptyString(artifact['path']);
    if (path === null) continue;
    hashes.set(path, nonEmptyString(artifact['content_hash']));
  }
  return hashes;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

interface UnaffectedEntry {
  path: string;
  content_hash: string | null;
  baseline_content_hash: string | null;
}

export function buildAutomationChangeSet(
  options: AutomationChangeOptions,
): AutomationChangeResult {
  const runDir = resolve(options.runDir);
  const baselineDir = resolve(options.baselineDir);

  // fresh 增量运行没有 run-local 清单；在生产入口播种，使变更集能按基线哈希
  // 判定未变用例，而不是要求调用方手工复制 code-manifest.json。
  seedRunManifestFromBaseline(runDir, baselineDir);

  // 先读取全部六个产物：任一缺失都立即失败，避免半套输入产生误导性变更集。
  const baselineCasesIr = requireArtifact(baselineDir, 'test-case-ir.json', '基线');
  const baselinePlan = requireArtifact(baselineDir, 'automation-plan-ir.json', '基线');
  const baselineManifest = requireArtifact(baselineDir, 'code-manifest.json', '基线');
  const runCasesIr = requireArtifact(runDir, 'test-case-ir.json', '运行');
  const runPlan = requireArtifact(runDir, 'automation-plan-ir.json', '运行');
  const runManifest = requireArtifact(runDir, 'code-manifest.json', '运行');

  const baselineCases = indexCases(baselineCasesIr);
  const runCases = indexCases(runCasesIr);
  const baselinePlanArtifacts = indexPlanArtifacts(baselinePlan);
  const runPlanArtifacts = indexPlanArtifacts(runPlan);
  const baselineHashes = indexManifestHashes(baselineManifest);
  const runHashes = indexManifestHashes(runManifest);

  // ---- 用例比较 ----
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  const unchanged: string[] = [];

  const allCaseIds = sortedUnique([
    ...baselineCases.keys(),
    ...runCases.keys(),
  ]);
  for (const caseId of allCaseIds) {
    const baselineCase = baselineCases.get(caseId);
    const runCase = runCases.get(caseId);
    if (baselineCase === undefined) {
      added.push(caseId);
    } else if (runCase === undefined) {
      removed.push(caseId);
    } else if (semanticCaseHash(baselineCase) !== semanticCaseHash(runCase)) {
      changed.push(caseId);
    } else {
      unchanged.push(caseId);
    }
  }

  // ---- 代码比较 ----
  const warnings = new Set<string>();
  const affected = new Set<string>();
  const removedCode = new Set<string>();
  const unaffected = new Map<string, UnaffectedEntry>();

  for (const caseId of [...added, ...changed]) {
    const artifact = runPlanArtifacts.get(caseId);
    if (artifact === undefined) {
      // 仅改变用例缺少新代码目标时告警；新增用例允许暂不生成代码。
      if (changed.includes(caseId)) {
        warnings.add(`missing_code: ${caseId}`);
      }
      continue;
    }
    affected.add(artifact);
  }

  for (const caseId of removed) {
    const artifact = baselinePlanArtifacts.get(caseId);
    if (artifact !== undefined) removedCode.add(artifact);
  }

  for (const caseId of unchanged) {
    const artifact = runPlanArtifacts.get(caseId);
    if (artifact === undefined) continue;
    const newHash = runHashes.get(artifact) ?? null;
    const baselineHash = baselineHashes.get(artifact) ?? null;
    if (newHash !== null && baselineHash !== null && newHash !== baselineHash) {
      // 用例语义未变但代码哈希漂移：必须视为受影响，交由后续增量流程处理。
      warnings.add(`code_changed_without_case_change: ${artifact}`);
      affected.add(artifact);
      continue;
    }
    unaffected.set(artifact, {
      path: artifact,
      content_hash: newHash,
      baseline_content_hash: baselineHash,
    });
  }

  // 未映射到任何用例的代码资产（例如 conftest.py）保持未受影响，但需告警。
  const mappedRunArtifacts = new Set(runPlanArtifacts.values());
  for (const [path, contentHash] of runHashes) {
    // 已受影响或已随用例移除的代码不再重复归入未受影响。
    if (
      mappedRunArtifacts.has(path) ||
      affected.has(path) ||
      removedCode.has(path)
    ) {
      continue;
    }
    warnings.add(`unmapped_artifact: ${path}`);
    unaffected.set(path, {
      path,
      content_hash: contentHash,
      baseline_content_hash: baselineHashes.get(path) ?? null,
    });
  }

  const code = {
    affected: sortedUnique(affected),
    removed: sortedUnique(removedCode),
    unaffected: sortedUnique([...unaffected.keys()])
      .map((path) => unaffected.get(path) as UnaffectedEntry),
  };

  const caseChanges = {
    added: sortedUnique(added),
    removed: sortedUnique(removed),
    changed: sortedUnique(changed),
    unchanged: sortedUnique(unchanged),
  };

  const warningList = sortedUnique(warnings);

  const summary = {
    added: caseChanges.added.length,
    removed: caseChanges.removed.length,
    changed: caseChanges.changed.length,
    unchanged: caseChanges.unchanged.length,
    affected_code: code.affected.length,
    removed_code: code.removed.length,
    unaffected_code: code.unaffected.length,
  };

  const sourceRefs: Dict[] = [];
  for (const [role, rootDir, data] of [
    ['baseline', baselineDir, baselineCasesIr],
    ['run', runDir, runCasesIr],
  ] as const) {
    sourceRefs.push({
      artifact_type: 'test_case_ir',
      role,
      path: artifactPath(rootDir, 'test-case-ir.json'),
      content_hash: nonEmptyString(data['content_hash']),
    });
  }
  for (const [role, rootDir, data] of [
    ['baseline', baselineDir, baselinePlan],
    ['run', runDir, runPlan],
  ] as const) {
    sourceRefs.push({
      artifact_type: 'automation_plan_ir',
      role,
      path: artifactPath(rootDir, 'automation-plan-ir.json'),
      content_hash: nonEmptyString(data['content_hash']),
    });
  }
  for (const [role, rootDir, data] of [
    ['baseline', baselineDir, baselineManifest],
    ['run', runDir, runManifest],
  ] as const) {
    sourceRefs.push({
      artifact_type: 'code_manifest',
      role,
      path: artifactPath(rootDir, 'code-manifest.json'),
      content_hash: nonEmptyString(data['content_hash']),
    });
  }

  sourceRefs.sort((left, right) => {
    const leftKey = `${String(left['artifact_type'])}\u0000${String(left['role'])}`;
    const rightKey = `${String(right['artifact_type'])}\u0000${String(right['role'])}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });

  const projectId =
    nonEmptyString(runCasesIr['project_id']) ??
    nonEmptyString(baselineCasesIr['project_id']) ??
    'unknown';
  const taskId =
    nonEmptyString(runCasesIr['task_id']) ??
    nonEmptyString(baselineCasesIr['task_id']) ??
    (basename(runDir) || 'automation');

  // content_hash 只覆盖确定性内容，排除自身哈希、创建时间与时间戳。
  const core: Dict = {
    artifact_type: 'automation_change_set',
    baseline_dir: baselineDir,
    run_dir: runDir,
    source_refs: sourceRefs,
    cases: caseChanges,
    code,
    warnings: warningList,
    summary,
  };
  const contentHash = sha256Text(pyJsonDumps(core, { sortKeys: true }));

  const changeSet: Dict = {
    artifact_id: `ACS-${contentHash.slice('sha256:'.length, 'sha256:'.length + 12)}`,
    artifact_type: 'automation_change_set',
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
    baseline_dir: baselineDir,
    run_dir: runDir,
    cases: caseChanges,
    code,
    warnings: warningList,
    summary,
  };

  const changeSetPath = join(runDir, CHANGE_SET_RELATIVE_PATH);
  writeJsonAtomic(changeSetPath, changeSet);

  return { changeSetPath, changeSet };
}

export const build_automation_change_set = buildAutomationChangeSet;
