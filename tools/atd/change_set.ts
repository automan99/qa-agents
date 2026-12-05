/** 根据基线和候选资产映射构建变更集。 */
import { canonicalJson, isDict } from './common.js';

type Obj = Record<string, any>;

function _canonical(value: unknown): string {
  return canonicalJson(value);
}

function _valueOr<T>(record: Obj, key: string, fallback: T): any | T {
  return key in record ? record[key] : fallback;
}

export function build_change_set_from_cases(
  baselineCases: Obj[],
  candidateCases: Obj[],
  impact: Obj,
  baseVersion = 'V1',
  targetVersion = 'V2',
): Obj {
  const base: Record<string, Obj> = {};
  for (const testCase of baselineCases) {
    if (isDict(testCase) && testCase['case_id']) {
      base[String(testCase['case_id'])] = testCase;
    }
  }
  const candidate: Record<string, Obj> = {};
  for (const testCase of candidateCases) {
    if (isDict(testCase) && testCase['case_id']) {
      candidate[String(testCase['case_id'])] = testCase;
    }
  }
  return build_change_set(base, candidate, impact, baseVersion, targetVersion);
}

export function build_change_set(
  base: Record<string, Obj>,
  candidate: Record<string, Obj>,
  impact: Obj,
  baseVersion = 'V1',
  targetVersion = 'V2',
): Obj {
  const impactByAsset: Record<string, unknown> = {};
  for (const item of Array.isArray(impact['affected_assets'])
    ? impact['affected_assets']
    : []) {
    if (isDict(item) && item['asset_id']) {
      impactByAsset[String(item['asset_id'])] = _valueOr(item, 'impact_type', '');
    }
  }

  const changes: Obj[] = [];
  const assetIds = [
    ...new Set([...Object.keys(base), ...Object.keys(candidate)]),
  ].sort();
  for (const assetId of assetIds) {
    const candidateItem = candidate[assetId];
    const candidateStatus = isDict(candidateItem)
      ? candidateItem['change_status']
      : null;

    let action: string;
    if (!(assetId in base)) {
      action = 'ADDED';
    } else if (!(assetId in candidate)) {
      action = 'OBSOLETE';
    } else if (candidateStatus === 'OBSOLETE') {
      action = 'OBSOLETE';
    } else if (candidateStatus === 'ADDED' || candidateStatus === 'NEW') {
      action = 'ADDED';
    } else if (_canonical(base[assetId]) !== _canonical(candidate[assetId])) {
      action = 'MODIFIED';
    } else {
      action = 'UNCHANGED';
    }

    const override = impactByAsset[assetId];
    if (override === 'REVIEW_REQUIRED') {
      action = 'REVIEW_REQUIRED';
    } else if (override === 'OBSOLETE') {
      action = 'OBSOLETE';
    } else if (override === 'MODIFY' && action === 'UNCHANGED') {
      action = 'MODIFIED';
    } else if (override === 'ADD_REQUIRED' && action === 'UNCHANGED') {
      action = 'REVIEW_REQUIRED';
    }

    changes.push({ asset_id: assetId, action });
  }

  return {
    base_version: baseVersion,
    target_version: targetVersion,
    changes,
    review_status: 'PENDING',
  };
}

export const buildChangeSetFromCases = build_change_set_from_cases;
export const buildChangeSet = build_change_set;
