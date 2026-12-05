/** 把测试点组织成模块并行分发单元。 */
import { slugifyIdentifier } from './common.js';

export function groupTestPoints(testPoints: unknown[]): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const point of testPoints) {
    if (typeof point !== 'object' || point === null || Array.isArray(point)) {
      continue;
    }
    const record = point as Record<string, unknown>;
    const pointId = record['id'];
    if (!pointId) continue;
    const module = slugifyIdentifier(record['module'] || 'unassigned');
    if (!(module in groups)) groups[module] = [];
    groups[module].push(String(pointId));
  }
  return groups;
}

export function buildModulePlan(testPoints: unknown[]): {
  modules: Record<string, { test_point_ids: string[]; case_id_prefix: string }>;
} {
  const groups = groupTestPoints(testPoints);
  const modules: Record<string, { test_point_ids: string[]; case_id_prefix: string }> = {};
  for (const [module, pointIds] of Object.entries(groups)) {
    modules[module] = {
      test_point_ids: pointIds,
      case_id_prefix: `TC-${module.toUpperCase().replace(/_/g, '-')}-`,
    };
  }
  return { modules };
}
