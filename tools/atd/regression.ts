/** 确定性地验证未受影响的用例保持不变。 */
import { canonicalJson, isDict } from './common.js';

type Obj = Record<string, any>;

function _canonical(value: unknown): string {
  return canonicalJson(value);
}

export function verify_unaffected(
  baselineCases: Obj[],
  mergedCases: Obj[],
  changeSet: Obj,
): Obj {
  const baselineById: Record<string, Obj> = {};
  for (const testCase of baselineCases) {
    if (isDict(testCase) && testCase['case_id']) {
      baselineById[String(testCase['case_id'])] = testCase;
    }
  }
  const mergedById: Record<string, Obj> = {};
  for (const testCase of mergedCases) {
    if (isDict(testCase) && testCase['case_id']) {
      mergedById[String(testCase['case_id'])] = testCase;
    }
  }
  const actions: Record<string, unknown> = {};
  for (const item of Array.isArray(changeSet['changes'])
    ? changeSet['changes']
    : []) {
    if (isDict(item) && item['asset_id']) {
      actions[String(item['asset_id'])] = 'action' in item ? item['action'] : 'UNCHANGED';
    }
  }

  const checked: string[] = [];
  const unexpected: Obj[] = [];
  for (const [caseId, baselineCase] of Object.entries(baselineById)) {
    const action = caseId in actions ? actions[caseId] : 'UNCHANGED';
    if (action !== 'UNCHANGED') continue;
    checked.push(caseId);
    const mergedCase = mergedById[caseId];
    if (mergedCase === undefined) {
      unexpected.push({ case_id: caseId, reason: '缺失' });
    } else if (_canonical(baselineCase) !== _canonical(mergedCase)) {
      unexpected.push({ case_id: caseId, reason: '内容已变更' });
    }
  }

  return {
    status: unexpected.length === 0 ? 'pass' : 'fail',
    checked,
    unexpected,
  };
}

export const verifyUnaffected = verify_unaffected;
