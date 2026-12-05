/** 构建需求到用例的可追溯性图和覆盖率。 */
import { Obj, isDict, pyStr, pyTruthy } from './coverage-core.js';

export const REL_DERIVED_FROM = 'DERIVED_FROM';
export const REL_COVERED_BY = 'COVERED_BY';
export const REL_VALIDATED_BY = 'VALIDATED_BY';

function _rows(artifacts: Obj, artifactType: string, field: string): Obj[] {
  const artifact = artifacts[artifactType];
  if (!isDict(artifact)) return [];
  const rows = artifact[field];
  if (!Array.isArray(rows)) return [];
  return rows.filter(isDict);
}

function _unique(items: Iterable<any>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (item === null || item === undefined) continue;
    const text = pyStr(item);
    if (seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

export function build_traceability(
  artifacts: Obj,
  generatedAt = '1970-01-01T00:00:00Z',
): Obj {
  const requirements = _rows(artifacts, 'requirement_ir', 'requirements');
  const rules = _rows(artifacts, 'business_rule_ir', 'rules');
  const points = _rows(artifacts, 'test_point_ir', 'test_points');
  const cases = _rows(artifacts, 'test_case_ir', 'test_cases');

  const requirementIds = new Set(requirements.filter((row) => pyTruthy(row['id'])).map((row) => row['id']));
  const ruleIds = new Set(rules.filter((row) => pyTruthy(row['id'])).map((row) => row['id']));
  const pointIds = new Set(points.filter((row) => pyTruthy(row['id'])).map((row) => row['id']));
  const caseIds = new Set(cases.filter((row) => pyTruthy(row['case_id'])).map((row) => row['case_id']));

  const nodes: Obj[] = [];
  for (const id of [...requirementIds].sort()) nodes.push({ id, type: 'requirement' });
  for (const id of [...ruleIds].sort()) nodes.push({ id, type: 'business_rule' });
  for (const id of [...pointIds].sort()) nodes.push({ id, type: 'test_point' });
  for (const id of [...caseIds].sort()) nodes.push({ id, type: 'test_case' });

  const edges: Obj[] = [];
  const edgeKeys = new Set<string>();

  const addEdge = (source: any, target: any, relation: string): void => {
    if (!pyTruthy(source) || !pyTruthy(target)) return;
    const key = `${pyStr(source)}\u0000${pyStr(target)}\u0000${relation}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from: source, to: target, relation });
  };

  const orphanRules: string[] = [];
  for (const rule of rules) {
    const ruleId = rule['id'];
    for (const requirementId of rule['requirement_ids'] || []) {
      if (requirementIds.has(requirementId)) {
        addEdge(ruleId, requirementId, REL_DERIVED_FROM);
      } else if (pyTruthy(ruleId)) {
        orphanRules.push(ruleId);
      }
    }
  }

  const orphanPoints: string[] = [];
  for (const point of points) {
    const pointId = point['id'];
    for (const requirementId of point['requirement_ids'] || []) {
      if (requirementIds.has(requirementId)) {
        addEdge(pointId, requirementId, REL_DERIVED_FROM);
      } else if (pyTruthy(pointId)) {
        orphanPoints.push(pointId);
      }
    }
    for (const ruleId of point['rule_ids'] || []) {
      if (ruleIds.has(ruleId)) {
        addEdge(pointId, ruleId, REL_VALIDATED_BY);
      } else if (pyTruthy(pointId)) {
        orphanPoints.push(pointId);
      }
    }
  }

  const orphanCases: string[] = [];
  for (const testCase of cases) {
    const caseId = testCase['case_id'];
    for (const pointId of testCase['test_point_ids'] || []) {
      if (pointIds.has(pointId)) {
        addEdge(caseId, pointId, REL_VALIDATED_BY);
      } else if (pyTruthy(caseId)) {
        orphanCases.push(caseId);
      }
    }
  }

  const coveredRequirements = new Set<any>();
  for (const point of points) {
    for (const requirementId of point['requirement_ids'] || []) {
      if (requirementIds.has(requirementId)) coveredRequirements.add(requirementId);
    }
  }

  const coveredPoints = new Set<any>();
  for (const testCase of cases) {
    for (const pointId of testCase['test_point_ids'] || []) {
      if (pointIds.has(pointId)) coveredPoints.add(pointId);
    }
  }

  return {
    generated_at: generatedAt,
    nodes,
    edges,
    coverage: {
      requirements: {
        total: requirementIds.size,
        covered: coveredRequirements.size,
      },
      test_points: {
        total: pointIds.size,
        covered: coveredPoints.size,
      },
      test_cases: { total: caseIds.size },
    },
    orphans: {
      business_rules: _unique(orphanRules),
      test_points: _unique(orphanPoints),
      test_cases: _unique(orphanCases),
    },
    uncovered_requirements: [...requirementIds].filter((id) => !coveredRequirements.has(id)).sort(),
    uncovered_test_points: [...pointIds].filter((id) => !coveredPoints.has(id)).sort(),
  };
}
