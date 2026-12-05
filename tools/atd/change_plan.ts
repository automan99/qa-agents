/** 把受影响资产组织成按模块划分的增量设计工作。 */

type Obj = Record<string, any>;

function isDict(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function _rows(artifacts: Obj, artifactType: string, field: string): Obj[] {
  const artifact = artifacts[artifactType];
  if (!isDict(artifact)) return [];
  const rows = artifact[field];
  if (!Array.isArray(rows)) return [];
  return rows.filter(isDict);
}

function _valueOr<T>(record: Obj, key: string, fallback: T): any | T {
  return key in record ? record[key] : fallback;
}

export function build_change_plan(impact: Obj, artifacts: Obj): Obj {
  const cases: Record<string, Obj> = {};
  for (const testCase of _rows(artifacts, 'test_case_ir', 'test_cases')) {
    if (testCase['case_id']) cases[String(testCase['case_id'])] = testCase;
  }
  const points: Record<string, Obj> = {};
  for (const point of _rows(artifacts, 'test_point_ir', 'test_points')) {
    if (point['id']) points[String(point['id'])] = point;
  }

  const modules: Record<string, Obj> = {};
  for (const affected of Array.isArray(impact['affected_assets'])
    ? impact['affected_assets']
    : []) {
    if (!isDict(affected)) continue;
    const assetId = affected['asset_id'];
    if (!assetId) continue;

    let module = 'unassigned';
    const caseIds: string[] = [];
    const pointIds: string[] = [];

    if (String(assetId) in cases) {
      module = cases[String(assetId)]['module'] || module;
      caseIds.push(String(assetId));
    } else if (String(assetId) in points) {
      module = points[String(assetId)]['module'] || module;
      pointIds.push(String(assetId));
    } else {
      for (const [caseId, testCase] of Object.entries(cases)) {
        const related = new Set([
          ...(Array.isArray(testCase['requirement_ids'])
            ? testCase['requirement_ids']
            : []),
          ...(Array.isArray(testCase['rule_ids']) ? testCase['rule_ids'] : []),
        ]);
        if (related.has(assetId)) {
          module = testCase['module'] || module;
          caseIds.push(caseId);
        }
      }
    }

    let entry = modules[module];
    if (!entry) {
      entry = {
        module,
        asset_ids: [],
        case_ids: [],
        test_point_ids: [],
        max_impact_level: 'LOW',
      };
      modules[module] = entry;
    }
    if (!entry['asset_ids'].includes(assetId)) {
      entry['asset_ids'].push(assetId);
    }
    for (const caseId of caseIds) {
      if (!entry['case_ids'].includes(caseId)) entry['case_ids'].push(caseId);
    }
    for (const pointId of pointIds) {
      if (!entry['test_point_ids'].includes(pointId)) {
        entry['test_point_ids'].push(pointId);
      }
    }
    const level = _valueOr(affected, 'impact_level', 'LOW');
    const order: Record<string, number> = {
      NONE: 0,
      LOW: 1,
      MEDIUM: 2,
      HIGH: 3,
      CRITICAL: 4,
    };
    if ((order[level] ?? 0) > (order[entry['max_impact_level']] ?? 0)) {
      entry['max_impact_level'] = level;
    }
  }

  return { modules };
}

export const buildChangePlan = build_change_plan;
