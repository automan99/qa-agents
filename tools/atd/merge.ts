/** 合并各模块测试用例产物，并做确定性的重复检查。 */

type Obj = Record<string, any>;

function isDict(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function merge_case_irs(artifacts: unknown[]): [Obj, string[]] {
  const merged: Obj[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const artifact of artifacts) {
    if (!isDict(artifact)) continue;
    const cases = 'test_cases' in artifact ? artifact['test_cases'] : [];
    if (!Array.isArray(cases)) continue;
    for (const testCase of cases) {
      if (!isDict(testCase)) continue;
      const caseId = testCase['case_id'];
      if (!caseId) {
        errors.push('测试用例缺少 case_id');
        continue;
      }
      const key = String(caseId);
      if (seen.has(key)) {
        errors.push(`case_id 重复：${caseId}`);
        continue;
      }
      seen.add(key);
      merged.push(testCase);
    }
  }

  return [{ test_cases: merged }, errors];
}

export const mergeCaseIrs = merge_case_irs;

export function merge_test_point_irs(artifacts: unknown[]): [Obj, string[]] {
  const merged: Obj[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const artifact of artifacts) {
    if (!isDict(artifact)) continue;
    const points = 'test_points' in artifact ? artifact['test_points'] : [];
    if (!Array.isArray(points)) continue;
    for (const point of points) {
      if (!isDict(point)) continue;
      const pointId = point['id'];
      if (!pointId) {
        errors.push('测试点缺少 id');
        continue;
      }
      const key = String(pointId);
      if (seen.has(key)) {
        errors.push(`测试点 id 重复：${key}`);
        continue;
      }
      seen.add(key);
      merged.push(point);
    }
  }

  return [{ test_points: merged }, errors];
}

