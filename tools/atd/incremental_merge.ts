/** 在保留 ID 的前提下，把基线用例与增量变更合并。 */

type Obj = Record<string, any>;

function isDict(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function merge_incremental_cases(
  baselineCases: Obj[],
  changedCases: Obj[],
): [Obj[], string[]] {
  const errors: string[] = [];
  const order: string[] = [];
  const baselineById: Record<string, Obj> = {};
  const mergedById: Record<string, Obj> = {};

  for (const testCase of baselineCases) {
    if (!isDict(testCase)) continue;
    const caseId = testCase['case_id'];
    if (!caseId) continue;
    baselineById[String(caseId)] = testCase;
    mergedById[String(caseId)] = { ...testCase };
    order.push(String(caseId));
  }

  const seenChanged = new Set<string>();
  for (const testCase of changedCases) {
    if (!isDict(testCase)) continue;
    const caseId = testCase['case_id'];
    if (!caseId) {
      errors.push('变更后的用例缺少 case_id');
      continue;
    }
    const key = String(caseId);
    if (seenChanged.has(key)) {
      errors.push(`变更用例重复：${caseId}`);
      continue;
    }
    seenChanged.add(key);

    const status = 'change_status' in testCase ? testCase['change_status'] : 'MODIFIED';
    if (status === 'ADDED' || status === 'NEW') {
      if (key in mergedById) {
        errors.push(`新增用例已存在：${caseId}`);
        continue;
      }
      mergedById[key] = { ...testCase };
      order.push(key);
    } else if (status === 'MODIFIED') {
      if (!(key in mergedById)) {
        errors.push(`被修改的用例不在基线中：${caseId}`);
        continue;
      }
      mergedById[key] = { ...testCase };
    } else if (status === 'OBSOLETE') {
      if (!(key in mergedById)) {
        errors.push(`被废弃的用例不在基线中：${caseId}`);
        continue;
      }
      mergedById[key] = {
        ...baselineById[key],
        change_status: 'OBSOLETE',
      };
    } else if (status === 'UNCHANGED') {
      continue;
    } else {
      errors.push(`未知的 change_status：${caseId}，${status}`);
    }
  }

  return [order.map((caseId) => mergedById[caseId]), errors];
}

export const mergeIncrementalCases = merge_incremental_cases;
