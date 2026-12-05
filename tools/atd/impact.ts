/** 沿可追溯性图做有界影响传播（TypeScript 版）。 */
import { isDict, pyJsonDumps, sha256Text } from './common.js';
import { sealArtifact } from './lifecycle.js';

type JsonObject = Record<string, unknown>;

function modules(assets: JsonObject): Map<string, string> {
  const result = new Map<string, string>();
  const pointSource = assets['test_point_ir'];
  const points = isDict(pointSource) ? pointSource['test_points'] : undefined;
  for (const point of Array.isArray(points) ? points : []) {
    if (isDict(point) && point['id'] && point['module']) {
      result.set(String(point['id']), String(point['module']));
    }
  }
  const caseSource = assets['test_case_ir'];
  const cases = isDict(caseSource) ? caseSource['test_cases'] : undefined;
  for (const testCase of Array.isArray(cases) ? cases : []) {
    if (isDict(testCase) && testCase['case_id'] && testCase['module']) {
      result.set(String(testCase['case_id']), String(testCase['module']));
    }
  }
  const requirementSource = assets['requirement_ir'];
  const requirements = isDict(requirementSource)
    ? requirementSource['requirements']
    : undefined;
  for (const requirement of Array.isArray(requirements) ? requirements : []) {
    if (isDict(requirement) && requirement['id'] && requirement['module']) {
      result.set(String(requirement['id']), String(requirement['module']));
    }
  }
  return result;
}

function impactType(changeType: string): string {
  if (changeType === 'DELETE') return 'OBSOLETE';
  if (['ADD', 'SPLIT', 'MERGE'].includes(changeType)) return 'ADD_REQUIRED';
  return 'MODIFY';
}

function impactLevel(depth: number): string {
  if (depth <= 1) return 'HIGH';
  if (depth === 2) return 'MEDIUM';
  return 'LOW';
}

function propagateSingle(
  root: string,
  reverse: Map<string, string[]>,
  moduleMap: Map<string, string>,
  maxDepth: number,
): [Map<string, number>, Map<string, string[]>] {
  const depths = new Map<string, number>([[root, 0]]);
  const paths = new Map<string, string[]>([[root, [root]]]);
  const queue: string[] = [root];

  while (queue.length > 0) {
    const current = queue.shift() as string;
    if ((depths.get(current) ?? 0) >= maxDepth) continue;
    const currentModule = moduleMap.get(current);
    for (const dependent of reverse.get(current) ?? []) {
      if (depths.has(dependent)) continue;
      const dependentModule = moduleMap.get(dependent);
      if (
        currentModule &&
        dependentModule &&
        currentModule !== dependentModule
      ) {
        continue;
      }
      depths.set(dependent, (depths.get(current) ?? 0) + 1);
      paths.set(dependent, [...(paths.get(current) ?? []), dependent]);
      queue.push(dependent);
    }
  }

  return [depths, paths];
}

export function propagateImpact(
  changeIr: JsonObject,
  traceability: JsonObject,
  assets: JsonObject,
  maxDepth = 3,
): JsonObject {
  const changes = changeIr['changes'];
  if (!Array.isArray(changes) || changes.length === 0) {
    return {
      change_id: null,
      change_ids: [],
      max_depth: maxDepth,
      affected_assets: [],
    };
  }

  const reverse = new Map<string, string[]>();
  const edges = traceability['edges'];
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!isDict(edge)) continue;
    const source = edge['from'];
    const target = edge['to'];
    if (source && target) {
      const key = String(target);
      const list = reverse.get(key);
      if (list) list.push(String(source));
      else reverse.set(key, [String(source)]);
    }
  }

  const moduleMap = modules(assets);
  const merged = new Map<
    string,
    { depth: number; path: string[]; change_type: string }
  >();
  const changeIds: string[] = [];

  for (const change of changes) {
    if (!isDict(change)) continue;
    const root = change['entity_id'];
    if (!root) continue;
    const changeId = change['change_id'];
    if (changeId) changeIds.push(String(changeId));
    const rootKey = String(root);
    const [depths, paths] = propagateSingle(
      rootKey,
      reverse,
      moduleMap,
      maxDepth,
    );
    const changeType = String(change['change_type'] ?? 'MODIFY');
    for (const [assetId, depth] of depths) {
      if (assetId === rootKey) continue;
      const existing = merged.get(assetId);
      if (existing && existing.depth <= depth) continue;
      merged.set(assetId, {
        depth,
        path: paths.get(assetId) ?? [],
        change_type: changeType,
      });
    }
  }

  const affected: JsonObject[] = [];
  for (const [assetId, info] of merged) {
    affected.push({
      asset_id: assetId,
      impact_type: impactType(info.change_type),
      impact_level: impactLevel(info.depth),
      reason: `经可追溯性传播，受影响深度为 ${info.depth}`,
      path: info.path,
    });
  }

  const firstChange = isDict(changes[0]) ? changes[0] : {};
  return {
    change_id: firstChange['change_id'] ?? null,
    change_ids: changeIds,
    max_depth: maxDepth,
    affected_assets: affected,
  };
}

export function buildImpactIr(
  changeIr: JsonObject,
  traceability: JsonObject,
  assets: JsonObject,
  projectId = 'UNKNOWN',
  taskId = 'UNKNOWN',
  createdAt = '1970-01-01T00:00:00Z',
): JsonObject {
  const result = propagateImpact(changeIr, traceability, assets);
  const changeId = result['change_id'] ? String(result['change_id']) : 'CHG-UNKNOWN';
  const affected = result['affected_assets'];
  return sealArtifact({
    artifact_id: `IMP-IR-${changeId}`,
    artifact_type: 'impact_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: [{ artifact: changeId }],
    created_by: 'atd-tool-plane',
    created_at: createdAt,
    version: 1,
    content_hash: sha256Text(pyJsonDumps(affected, { sortKeys: true })),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    impact_id: `IMP-${changeId}`,
    change_id: changeId,
    affected_assets: affected,
  });
}
