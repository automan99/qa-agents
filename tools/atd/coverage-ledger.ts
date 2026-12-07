/** 覆盖义务台账、调和、指标与评审合并（Python coverage.py 的 TS 移植）。 */
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

import {
  PY_FLOATS,
  canonicalJson,
  pyStr as commonPyStr,
} from './common.js';

import {
  Obj,
  RISK_TIER_KEYS,
  TIER_RANK,
  ValueError,
  _dicts,
  _json_copy,
  compute_obligation_id,
  isDict,
  pyEqual,
  pyIter,
  pyJsonDumps,
  pyOr,
  pyRound,
  pyStr,
  pyTruthy,
  sha256HexCompat,
  typed_target_key,
  matching_scope_exclusion,
  scope_exclusion_disposition,
} from './coverage-core.js';
import { derive_obligations } from './coverage-generators.js';

export const GENERATOR_VERSION = '1.0.0';

export const OBLIGATION_STATUSES = [
  'uncovered',
  'point_covered',
  'covered',
  'not_applicable_proposed',
  'not_applicable',
  'pending',
  'waived',
  'stale',
];

export const _RISK_WEIGHTS: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
export const _GAP_REASONS: Record<string, string> = {
  uncovered: '义务尚未被测试点或用例覆盖',
  pending: '来源信息不足，义务待确认',
  not_applicable_proposed: 'N/A 提议待评审确认或人工豁免',
  stale: '来源产物已变化，旧证据失效，需重新调和',
};

export function _ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 1.0;
  return pyRound(numerator / denominator, 4);
}

/**
 * 在所属对象上标记某个键对应 Python float。
 *
 * Python 的覆盖率比例是 `float`，即使值为 0 或 1 也输出 `0.0` / `1.0`。
 * 这里保持 `_ratio` 返回普通 number（调用方仍可用 `===` 比较），只在
 * 序列化容器上打标记，让 `writeJsonAtomic` / `canonicalJson` 输出 Python 形式。
 */
export function markFloatField(container: Obj, key: string): void {
  const record = container as Record<PropertyKey, any>;
  let marks = record[PY_FLOATS] as Set<string | number> | undefined;
  if (!marks) {
    marks = new Set<string | number>();
    Object.defineProperty(container, PY_FLOATS, {
      value: marks,
      enumerable: false,
      configurable: true,
      writable: false,
    });
  }
  marks.add(key);
}

export function _non_empty(value: any): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

export function _string_list(value: any): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item: any) => typeof item === 'string' && item))].sort();
}

export function verify_evidence(obligation: Obj, evidence: Obj): boolean {
  if (!isDict(obligation) || !isDict(evidence)) return false;
  const required = obligation['required_evidence'];
  if (!Array.isArray(required) || required.length === 0) return true;
  const expectedAll = isDict(obligation['expected_values']) ? obligation['expected_values'] : {};

  for (const entry of required) {
    if (!isDict(entry)) return false;
    const field = entry['field'];
    const match = entry['match'];
    if (typeof field !== 'string' || !field) return false;
    if (typeof match !== 'string' || !match) return false;

    if (match === 'equals' || match === 'enum') {
      if (!(field in expectedAll) || !(field in evidence)) return false;
      const expected = expectedAll[field];
      const actual = evidence[field];
      if (match === 'equals') {
        if (!pyEqual(actual, expected)) return false;
      } else {
        if (!Array.isArray(expected)) return false;
        if (!expected.some((item: any) => pyEqual(actual, item))) return false;
      }
    } else if (match === 'present' || match === 'non_empty') {
      if (!(field in evidence) || !_non_empty(evidence[field])) return false;
    } else if (match === 'regex') {
      if (!(field in expectedAll) || !(field in evidence)) return false;
      const pattern = expectedAll[field];
      if (typeof pattern !== 'string') return false;
      try {
        if (!new RegExp('^(?:' + pattern + ')$').test(pyStr(evidence[field]))) return false;
      } catch {
        return false;
      }
    } else {
      // 未知匹配规则失败关闭。
      return false;
    }
  }
  return true;
}

export function _row_inactive(row: Obj): boolean {
  const status = pyStr(pyOr(row['status'], '')).trim().toLowerCase();
  if (['deprecated', 'obsolete', 'cancelled', 'inactive', 'retired'].includes(status)) return true;
  const changeStatus = pyStr(pyOr(row['change_status'], '')).trim().toUpperCase();
  return changeStatus === 'OBSOLETE';
}

export function _evidence_index(rows: any[], idField: string): Map<string, [string, Obj][]> {
  const index = new Map<string, [string, Obj][]>();
  for (const row of _dicts(rows)) {
    if (_row_inactive(row)) continue;
    let rowId = row[idField];
    rowId = typeof rowId === 'string' ? rowId : '';
    const listed = pyIter(pyOr(row['coverage_obligation_ids'], []))
      .filter((item: any) => typeof item === 'string' && item);
    for (const evidence of _dicts(row['coverage_evidence'])) {
      let obligationId = evidence['obligation_id'];
      if (typeof obligationId !== 'string' || !obligationId) {
        if (listed.length === 1) obligationId = listed[0];
        else continue;
      }
      if (!index.has(obligationId)) index.set(obligationId, []);
      index.get(obligationId)!.push([rowId, evidence]);
    }
  }
  return index;
}

export function _sources_changed(ledgerHashes: any, sourceHashes: Obj | null | undefined): boolean {
  if (!isDict(sourceHashes) || Object.keys(sourceHashes).length === 0) return false;
  const hashes = isDict(ledgerHashes) ? ledgerHashes : {};
  for (const [key, value] of Object.entries(sourceHashes)) {
    if (!pyEqual(hashes[key], value)) return true;
  }
  return false;
}

export const _CONFIRMED_VALUES = new Set(['confirmed', 'approved', 'accepted', 'complete', 'done']);

export function _disposition_confirmed(disposition: Obj | null | undefined): boolean {
  if (!isDict(disposition)) return false;
  for (const key of ['reviewer_confirmed', 'confirmed', 'approved']) {
    if (disposition[key] === true) return true;
  }
  for (const key of ['review_status', 'reviewer_status', 'status']) {
    const value = disposition[key];
    if (typeof value === 'string' && _CONFIRMED_VALUES.has(value.trim().toLowerCase())) return true;
  }
  for (const key of ['confirmed_by', 'reviewed_by', 'reviewer']) {
    const value = disposition[key];
    if (typeof value === 'string' && value.trim()) return true;
  }
  return false;
}

export function _status_counts(obligations: Obj[]): Obj {
  const counts: Obj = {};
  for (const status of OBLIGATION_STATUSES) counts[status] = 0;
  counts['total'] = obligations.length;
  for (const obligation of obligations) {
    const status = obligation['status'];
    if (typeof status === 'string' && status in counts) counts[status] += 1;
  }
  return counts;
}

export function _breakdown(
  obligations: Obj[],
  keyOf: (obligation: Obj) => string,
  keyOrder?: readonly string[] | null,
): Obj {
  const buckets = new Map<string, Obj>();
  for (const obligation of obligations) {
    const key = keyOf(obligation);
    if (!buckets.has(key)) buckets.set(key, _status_counts([]));
    const bucket = buckets.get(key)!;
    bucket['total'] += 1;
    const status = obligation['status'];
    if (typeof status === 'string' && status in bucket) bucket[status] += 1;
  }
  let ordered: string[];
  if (keyOrder !== undefined && keyOrder !== null) {
    ordered = [...keyOrder].filter((key) => buckets.has(key));
    ordered.push(...[...buckets.keys()].filter((key) => !ordered.includes(key)).sort());
  } else {
    ordered = [...buckets.keys()].sort();
  }
  const result: Obj = {};
  for (const key of ordered) {
    const bucket = buckets.get(key)!;
    const applicable = bucket['total'] - bucket['not_applicable'] - bucket['waived'];
    bucket['applicable'] = applicable;
    bucket['point_obligation_coverage'] = _ratio(
      bucket['point_covered'] + bucket['covered'],
      applicable,
    );
    bucket['obligation_evidence_coverage'] = _ratio(bucket['covered'], applicable);
    markFloatField(bucket, 'point_obligation_coverage');
    markFloatField(bucket, 'obligation_evidence_coverage');
    result[key] = bucket;
  }
  return result;
}

export function _ledger_summary(obligations: Obj[]): Obj {
  const counts = _status_counts(obligations);
  const summary: Obj = { ...counts };
  const byDisposition: Obj = {};
  for (const status of OBLIGATION_STATUSES) byDisposition[status] = counts[status];
  summary['by_disposition'] = byDisposition;
  summary['by_family'] = _breakdown(
    obligations,
    (obligation) => pyStr(pyOr(obligation['family'], '')),
  );
  summary['by_risk_tier'] = _breakdown(
    obligations,
    (obligation) => pyStr(pyOr(obligation['risk_level'], '')),
    RISK_TIER_KEYS,
  );
  return summary;
}

export function _ledger_gaps(obligations: Obj[]): Obj[] {
  const gaps: Obj[] = [];
  const sorted = [...obligations].sort(
    (left, right) => compareStrings(pyStr(pyOr(left['obligation_id'], '')), pyStr(pyOr(right['obligation_id'], ''))),
  );
  for (const obligation of sorted) {
    const status = obligation['status'];
    if (typeof status !== 'string' || !(status in _GAP_REASONS)) continue;
    gaps.push({
      obligation_id: obligation['obligation_id'] ?? null,
      family: obligation['family'] ?? null,
      risk_level: obligation['risk_level'] ?? null,
      status,
      reason: _GAP_REASONS[status],
    });
  }
  return gaps;
}

export function _normalize_obligation(raw: Obj): Obj {
  const obligation = _json_copy(raw);
  const defaults: Record<string, string> = {
    origin: 'catalog',
    family: 'unknown',
    dimension_id: '',
    coverage_item: 'unknown',
    technique: '',
  };
  for (const [key, defaultValue] of Object.entries(defaults)) {
    if (typeof obligation[key] !== 'string') obligation[key] = defaultValue;
  }
  if (!isDict(obligation['target'])) obligation['target'] = {};
  if (!(RISK_TIER_KEYS as readonly string[]).includes(obligation['risk_level'])) {
    obligation['risk_level'] = 'MEDIUM';
  }
  if (!Array.isArray(obligation['required_evidence'])) obligation['required_evidence'] = [];
  if (!Array.isArray(obligation['source_refs'])) obligation['source_refs'] = [];
  const coveredBy = isDict(obligation['covered_by']) ? obligation['covered_by'] : {};
  obligation['covered_by'] = {
    test_point_ids: _string_list(coveredBy['test_point_ids']),
    test_case_ids: _string_list(coveredBy['test_case_ids']),
  };
  if (!('disposition' in obligation)) obligation['disposition'] = null;
  if (!OBLIGATION_STATUSES.includes(obligation['status'])) obligation['status'] = 'uncovered';
  return obligation;
}

export function _source_artifact_hashes(artifacts: any): Record<string, string> {
  const hashes: Record<string, string> = {};
  if (!isDict(artifacts)) return hashes;
  for (const key of Object.keys(artifacts).sort()) {
    const value = artifacts[key];
    const contentHash = isDict(value) ? value['content_hash'] : null;
    if (typeof contentHash === 'string' && contentHash) {
      hashes[key] = contentHash;
      continue;
    }
    let payload: string;
    try {
      payload = canonicalJson(value);
    } catch (error) {
      if (error instanceof TypeError || error instanceof ValueError) continue;
      throw error;
    }
    hashes[key] = 'sha256:' + sha256HexCompat(payload);
  }
  return hashes;
}

export function collect_exclusions(artifacts: Obj): Obj[] {
  const exclusions: Obj[] = [];
  for (const artifactType of Object.keys(artifacts).sort()) {
    const data = artifacts[artifactType];
    if (!isDict(data)) continue;
    if (data['status'] === 'deprecated') {
      exclusions.push({
        artifact_type: artifactType,
        field: 'artifact',
        row_id: pyStr(pyOr(data['artifact_id'], artifactType)),
        reason: 'deprecated',
      });
    }
    for (const field of Object.keys(data).sort()) {
      const rows = data[field];
      if (!Array.isArray(rows)) continue;
      rows.forEach((row: any, index: number) => {
        if (!isDict(row)) return;
        if (!(row['status'] === 'deprecated' || row['deprecated'] === true)) return;
        let rowId: string | null = null;
        for (const key of ['id', 'rule_id', 'case_id', 'point_id', 'operation_id', 'name']) {
          const value = row[key];
          if (typeof value === 'string' && value) {
            rowId = value;
            break;
          }
        }
        exclusions.push({
          artifact_type: artifactType,
          field,
          row_id: rowId ?? `${field}[${index}]`,
          reason: 'deprecated',
        });
      });
    }
  }
  exclusions.sort((left, right) => compareStrings(
    left['artifact_type'],
    right['artifact_type'],
  ) || compareStrings(left['field'], right['field']) || compareStrings(
    pyStr(left['row_id']),
    pyStr(right['row_id']),
  ));
  return exclusions;
}

export function build_ledger(
  obligations: any[],
  artifacts: Obj,
  options: {
    catalog_version: string;
    generated_at?: string;
    exclusions?: Obj[] | null;
  },
): Obj {
  const normalized = _dicts(obligations).map((obligation) => _normalize_obligation(obligation));
  normalized.sort((left, right) => compareTuple(
    pyOr(left['family'], ''),
    typed_target_key(pyOr(left['target'], {})),
    pyOr(left['dimension_id'], ''),
    pyOr(left['coverage_item'], ''),
    pyOr(right['family'], ''),
    typed_target_key(pyOr(right['target'], {})),
    pyOr(right['dimension_id'], ''),
    pyOr(right['coverage_item'], ''),
  ));
  return {
    catalog_version: pyStr(options.catalog_version),
    generator_version: GENERATOR_VERSION,
    generated_at: pyStr(options.generated_at ?? '1970-01-01T00:00:00Z'),
    obligations: normalized,
    summary: _ledger_summary(normalized),
    gaps: _ledger_gaps(normalized),
    exclusions: Array.isArray(options.exclusions)
      ? _json_copy(options.exclusions)
      : collect_exclusions(artifacts),
    source_artifact_hashes: _source_artifact_hashes(artifacts),
  };
}

export function _proposal_index(rows: any, idField = 'obligation_id'): Map<string, Obj> {
  const index = new Map<string, Obj>();
  for (const row of _dicts(rows)) {
    const key = row[idField];
    if (typeof key === 'string' && key && !index.has(key)) index.set(key, row);
  }
  return index;
}

export function _waiver_has_prior_disposition(_priorStatus: any, disposition: any): boolean {
  if (!isDict(disposition)) return false;
  return ['not_applicable', 'pending'].includes(disposition['requested_disposition']);
}

export function reconcile(
  ledger: Obj,
  points: any[],
  cases: any[],
  dispositions: any[],
  waivers: any[],
  options: { source_hashes?: Obj | null } = {},
): Obj {
  const sourceHashes = options.source_hashes ?? null;
  const result: Obj = isDict(ledger) ? _json_copy(ledger) : {};
  const obligations = _dicts(result['obligations']).map((obligation) => _normalize_obligation(obligation));
  const pointIndex = _evidence_index(_dicts(points), 'id');
  const caseIndex = _evidence_index(_dicts(cases), 'case_id');
  const dispositionIndex = _proposal_index(_dicts(dispositions));
  const waiverIndex = _proposal_index(_dicts(waivers));
  const sourcesChanged = _sources_changed(result['source_artifact_hashes'], sourceHashes);

  for (const obligation of obligations) {
    const obligationId = obligation['obligation_id'];
    const priorStatus = obligation['status'];
    const passingPoints = [...new Set(
      (pointIndex.get(obligationId) ?? [])
        .filter(([rowId, evidence]) => pyTruthy(rowId) && verify_evidence(obligation, evidence))
        .map(([rowId]) => rowId),
    )].sort(compareStrings);
    const passingCases = [...new Set(
      (caseIndex.get(obligationId) ?? [])
        .filter(([rowId, evidence]) => pyTruthy(rowId) && verify_evidence(obligation, evidence))
        .map(([rowId]) => rowId),
    )].sort(compareStrings);
    const disposition = dispositionIndex.get(obligationId);
    const priorDisposition = isDict(obligation['disposition'])
      ? obligation['disposition']
      : null;
    const effectiveDisposition = isDict(disposition) ? disposition : priorDisposition;
    const waiver = waiverIndex.get(obligationId);
    const riskLevel = obligation['risk_level'];

    let status: string;
    if (priorStatus === 'stale') {
      // 粘滞：旧证据在重新派生/显式重新验证前不能自动恢复。
      status = 'stale';
    } else if (sourcesChanged && ['covered', 'point_covered', 'waived'].includes(priorStatus)) {
      status = 'stale';
    } else if (passingCases.length > 0) {
      status = 'covered';
    } else if (passingPoints.length > 0) {
      status = 'point_covered';
    } else if (
      ['HIGH', 'CRITICAL'].includes(riskLevel) &&
      waiver !== undefined &&
      _waiver_has_prior_disposition(priorStatus, disposition)
    ) {
      status = 'waived';
    } else if (
      (isDict(effectiveDisposition) &&
        (effectiveDisposition['requested_disposition'] === 'not_applicable' ||
          effectiveDisposition['requested'] === 'not_applicable')) ||
      priorStatus === 'not_applicable_proposed'
    ) {
      if (['LOW', 'MEDIUM'].includes(riskLevel) && _disposition_confirmed(effectiveDisposition)) {
        status = 'not_applicable';
      } else {
        status = 'not_applicable_proposed';
      }
    } else if (
      (isDict(effectiveDisposition) && effectiveDisposition['requested_disposition'] === 'pending') ||
      priorStatus === 'pending'
    ) {
      status = 'pending';
    } else {
      status = 'uncovered';
    }

    obligation['status'] = status;
    let coveredBy: Obj;
    if (status === 'covered') {
      coveredBy = { test_point_ids: passingPoints, test_case_ids: passingCases };
    } else if (status === 'point_covered') {
      coveredBy = { test_point_ids: passingPoints, test_case_ids: [] };
    } else {
      coveredBy = { test_point_ids: [], test_case_ids: [] };
    }
    obligation['covered_by'] = coveredBy;

    if (status === 'pending') {
      const rationale = isDict(effectiveDisposition) ? effectiveDisposition['rationale'] : null;
      const dispositionQuestion = isDict(effectiveDisposition) ? effectiveDisposition['question'] : null;
      const question =
        pyOr(dispositionQuestion, null) ||
        pyOr(obligation['question'], null) ||
        '来源信息不足，义务待确认。';
      obligation['question'] = question;
      obligation['disposition'] = {
        requested: 'pending',
        rationale: pyOr(rationale, ''),
        question,
      };
    } else if (status === 'not_applicable' || status === 'not_applicable_proposed') {
      obligation['disposition'] = {
        requested: 'not_applicable',
        rationale: pyStr(
          pyOr(isDict(effectiveDisposition) ? effectiveDisposition['rationale'] : '', ''),
        ),
        confirmed: status === 'not_applicable',
      };
    } else if (status === 'waived') {
      obligation['disposition'] = {
        requested: 'waiver',
        waiver_id: isDict(waiver) ? (waiver['waiver_id'] ?? null) : null,
        expires_at: isDict(waiver) ? (waiver['expires_at'] ?? null) : null,
      };
    } else {
      obligation['disposition'] = null;
    }
  }

  obligations.sort((left, right) => compareTuple(
    pyOr(left['family'], ''),
    typed_target_key(pyOr(left['target'], {})),
    pyOr(left['dimension_id'], ''),
    pyOr(left['coverage_item'], ''),
    pyOr(right['family'], ''),
    typed_target_key(pyOr(right['target'], {})),
    pyOr(right['dimension_id'], ''),
    pyOr(right['coverage_item'], ''),
  ));
  result['obligations'] = obligations;
  result['summary'] = _ledger_summary(obligations);
  result['gaps'] = _ledger_gaps(obligations);
  if (!Array.isArray(result['exclusions'])) result['exclusions'] = [];
  let recordedHashes = result['source_artifact_hashes'];
  if (!isDict(recordedHashes)) recordedHashes = {};
  if (sourcesChanged && isDict(sourceHashes)) {
    // 重定基：同一来源变化只在首次调和时触发 stale。
    recordedHashes = { ...recordedHashes, ...sourceHashes };
  }
  result['source_artifact_hashes'] = recordedHashes;
  return result;
}

export function coverage_metrics(ledger: Obj): Obj {
  const source = isDict(ledger) ? ledger : {};
  const obligations = _dicts(source['obligations']);
  const counts = _status_counts(obligations);
  const total = counts['total'];
  const applicable = total - counts['not_applicable'] - counts['waived'];
  const dispositioned =
    counts['point_covered'] +
    counts['covered'] +
    counts['not_applicable'] +
    counts['pending'] +
    counts['waived'];

  const tupleObligations = obligations.filter((obligation) =>
    pyStr(pyOr(obligation['coverage_item'], '')).startsWith('tuple:'),
  );
  const tupleCovered = tupleObligations.filter((obligation) => obligation['status'] === 'covered').length;

  let weightTotal = 0;
  let weightCovered = 0;
  for (const obligation of obligations) {
    const weight = _RISK_WEIGHTS[pyStr(pyOr(obligation['risk_level'], '')).toUpperCase()] ?? 0;
    weightTotal += weight;
    if (obligation['status'] === 'covered') weightCovered += weight;
  }

  const result: Obj = {
    obligation_total: total,
    obligation_disposition_completeness: _ratio(dispositioned, total),
    point_obligation_coverage: _ratio(counts['point_covered'] + counts['covered'], applicable),
    obligation_evidence_coverage: _ratio(counts['covered'], applicable),
    tuple_coverage: _ratio(tupleCovered, tupleObligations.length),
    risk_coverage_weighted: _ratio(weightCovered, weightTotal),
    by_family: _breakdown(
      obligations,
      (obligation) => pyStr(pyOr(obligation['family'], '')),
    ),
    by_risk_tier: _breakdown(
      obligations,
      (obligation) => pyStr(pyOr(obligation['risk_level'], '')),
      RISK_TIER_KEYS,
    ),
    stale: counts['stale'],
  };
  for (const key of [
    'obligation_disposition_completeness',
    'point_obligation_coverage',
    'obligation_evidence_coverage',
    'tuple_coverage',
    'risk_coverage_weighted',
  ]) {
    markFloatField(result, key);
  }
  return result;
}

export function _artifact_rows(artifacts: Obj, artifactType: string, field: string): Obj[] {
  const artifact = artifacts[artifactType];
  if (!isDict(artifact)) return [];
  return _dicts(artifact[field]);
}

export function load_coverage_context(
  artifacts: any,
  options: { verified_waivers?: any[] | null; source_hashes?: Obj | null } = {},
): Obj {
  const sourceArtifacts = isDict(artifacts) ? artifacts : {};
  let ledger = sourceArtifacts['coverage_obligation_ir'];
  ledger = isDict(ledger) ? _json_copy(ledger) : build_ledger([], {}, { catalog_version: 'unknown' });

  const points = _artifact_rows(sourceArtifacts, 'test_point_ir', 'test_points');
  const cases = _artifact_rows(sourceArtifacts, 'test_case_ir', 'test_cases');
  const dispositions = _artifact_rows(sourceArtifacts, 'coverage_disposition_ir', 'dispositions');
  // 原始 waiver 产物不得直接生效；仅接受调用方已验证的列表。
  const waivers = Array.isArray(options.verified_waivers) ? _dicts(options.verified_waivers) : [];

  const reconciled = reconcile(ledger, points, cases, dispositions, waivers, {
    source_hashes: options.source_hashes ?? null,
  });
  const obligations = reconciled['obligations'] ?? [];
  const byId: Obj = {};
  for (const obligation of obligations) {
    if (typeof obligation['obligation_id'] === 'string') {
      byId[obligation['obligation_id']] = obligation;
    }
  }
  return {
    ledger: reconciled,
    obligations,
    by_id: byId,
    test_points: points,
    test_cases: cases,
    dispositions,
    waivers,
    summary: reconciled['summary'] ?? {},
    gaps: reconciled['gaps'] ?? [],
    metrics: coverage_metrics(reconciled),
  };
}

// ---------------------------------------------------------------------------
// 用例意图哈希、评审输入净化与评审员义务合并
// ---------------------------------------------------------------------------

export const REVIEW_INPUT_ALLOWED_TYPES = [
  'requirement_ir',
  'business_rule_ir',
  'document_ir',
  'interface_ir',
  'strategy_ir',
  'test_model_ir',
  'risk_ir',
  'experience_context',
];
export const REVIEW_INPUT_EXCLUDED_TYPES = [
  'test_point_ir',
  'test_case_ir',
  'coverage_obligation_ir',
  'coverage_disposition_ir',
  'coverage_waiver',
  'coverage_metrics',
  'review_report',
  'review_obligations',
];

export function compute_intent_hash(testCase: Obj): string {
  const normalise = (value: any): any => {
    if (isDict(value)) {
      const result: Obj = {};
      for (const key of Object.keys(value).sort()) {
        result[String(key)] = normalise(value[key]);
      }
      return result;
    }
    if (Array.isArray(value)) return value.map(normalise);
    return value;
  };

  const source = isDict(testCase) ? testCase : {};
  const payload = {
    requirement_ids: normalise(pyOr(source['requirement_ids'], [])),
    rule_ids: normalise(pyOr(source['rule_ids'], [])),
    coverage_obligation_ids: normalise(pyOr(source['coverage_obligation_ids'], [])),
    test_data: normalise(pyOr(source['test_data'], [])),
    expected_results: normalise(pyOr(source['expected_results'], [])),
  };
  const serialised = canonicalJson(payload, { default: (item) => commonPyStr(item) });
  return createHash('sha256').update(serialised, 'utf8').digest('hex');
}

export function _sha256_bytes(data: Buffer): string {
  return 'sha256:' + createHash('sha256').update(data).digest('hex');
}

export function _write_bytes_atomic(path: string, data: Buffer | string): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  const tmpName = join(
    parent,
    `.${path.slice(parent.length + 1)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    writeFileSync(tmpName, data);
    renameSync(tmpName, path);
  } finally {
    if (existsSync(tmpName)) {
      try {
        unlinkSync(tmpName);
      } catch {
        // 忽略清理失败
      }
    }
  }
}

function _isAncestor(ancestor: string, child: string): boolean {
  return child !== ancestor && child.startsWith(ancestor.endsWith(sep) ? ancestor : ancestor + sep);
}

export function sanitize_review_input(
  runDir: string,
  outputDir: string,
  catalogPath: string,
): Obj {
  const run = resolve(runDir);
  const output = resolve(outputDir);
  const catalog = resolve(catalogPath);
  if (!existsSync(catalog) || !statSync(catalog).isFile()) {
    throw new ValueError(`覆盖项目录不存在：${catalogPath}`);
  }

  const allowed = new Set(REVIEW_INPUT_ALLOWED_TYPES);
  // 输出目录必须是一次全新的净化快照。仅允许两种情况：目录不存在，
  // 或目录位于运行目录内（例如 run/review-input）从而可以安全重建；
  // 绝不删除运行目录之外的任意既有目录。
  if (output === resolve(join(run, 'artifacts'))) {
    throw new ValueError('评审输入输出目录不能覆盖运行产物目录');
  }
  if (output === run || _isAncestor(output, run)) {
    throw new ValueError('评审输入输出目录不能是运行目录或其祖先');
  }
  if (existsSync(output)) {
    if (!_isAncestor(run, output)) {
      throw new ValueError(`已存在的评审输入输出目录必须位于运行目录内：${outputDir}`);
    }
    rmSync(output, { recursive: true, force: true });
  }
  const artifactsOut = join(output, 'artifacts');
  mkdirSync(artifactsOut, { recursive: true });

  const files: Obj[] = [];
  const excluded: Obj[] = [];
  const artifactDir = join(run, 'artifacts');
  const entries = existsSync(artifactDir)
    ? readdirSync(artifactDir).filter((name) => name.endsWith('.json') && !name.startsWith('.')).sort()
    : [];
  for (const name of entries) {
    const path = join(artifactDir, name);
    let data: any;
    try {
      data = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      excluded.push({ path: name, reason: 'invalid_json' });
      continue;
    }
    const artifactType = isDict(data) ? data['artifact_type'] : null;
    if (!allowed.has(artifactType)) {
      excluded.push({
        path: name,
        artifact_type: artifactType ?? null,
      });
      continue;
    }
    const raw = readFileSync(path);
    _write_bytes_atomic(join(artifactsOut, name), raw);
    files.push({
      path: `artifacts/${name}`,
      artifact_type: artifactType,
      sha256: _sha256_bytes(raw),
    });
  }

  const raw = readFileSync(catalog);
  _write_bytes_atomic(join(output, 'coverage', 'catalog.yaml'), raw);
  files.push({
    path: 'coverage/catalog.yaml',
    artifact_type: 'coverage_catalog',
    sha256: _sha256_bytes(raw),
  });

  const excludedKeys = new Set(
    excluded.map((item) => pyStr(pyOr(
      pyOr(item['artifact_type'], item['reason']),
      pyOr(item['path'], '').split('/').pop(),
    ))),
  );
  const manifest: Obj = {
    files: [...files].sort((left, right) => compareStrings(left['path'], right['path'])),
    allowed: [...REVIEW_INPUT_ALLOWED_TYPES],
    excluded: [...excludedKeys].sort(),
    excluded_files: [...excluded].sort((left, right) => compareStrings(left['path'], right['path'])),
    excluded_types: [...REVIEW_INPUT_EXCLUDED_TYPES],
  };
  _write_bytes_atomic(
    join(output, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  return manifest;
}

export function _source_ref_key(value: any): string {
  return pyJsonDumps(value, { defaultStr: true });
}

export function _merge_source_refs(existing: any, incoming: any): any[] {
  const result = Array.isArray(existing) ? _json_copy(existing) : [];
  const seen = new Set(result.map((item: any) => _source_ref_key(item)));
  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (!(isDict(item) || typeof item === 'string')) continue;
    const key = _source_ref_key(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(_json_copy(item));
  }
  return result;
}

/**
 * 评审员义务规范化后的合并签名。
 *
 * `core` 是该族义务的必需判别串，`optional` 保存只在双方都携带时才参与比较的
 * 判别字段（例如 requirement 的 `field`、state 的 `transition`）。工具平面独占
 * 义务的 ID、排序与去重，因此评审员给出的 `obligation_id` 和 `canonical_key`
 * 都不能直接作为去重依据。
 */
interface ReviewMergeSignature {
  core: string;
  optional: Obj;
  mergeable: boolean;
}

export interface ReviewMergeRowInfo {
  index: number;
  reviewer_obligation_id: string | null;
  obligation_id: string | null;
  action: 'added' | 'merged' | 'skipped';
  conflict: boolean;
  reason?: string;
}

export interface ReviewMergeStats {
  added: number;
  merged: number;
  conflicts: number;
  skipped: number;
  potential_duplicates: number;
  rows: ReviewMergeRowInfo[];
  id_map: Record<string, string>;
  warnings: Obj[];
}

export interface MergeReviewerOptions {
  onResult?: (stats: ReviewMergeStats) => void;
  /** 实体别名（模型 id -> 人类可读 name），用于 data 族跨表示合并。 */
  entityAliases?: Record<string, string>;
  /** strategy_ir.coverage_exclusions 的结构化排除项。 */
  scopeExclusions?: Obj[];
}

/** 通用兜底键排除的字段：模型侧标识与分层信息不参与语义去重。 */
const _REVIEW_MERGE_IGNORED = new Set([
  'type',
  'id',
  'priority',
  'interface_criticality',
]);

function _mergeScalar(value: any): string | null {
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? text : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return pyStr(value);
  return null;
}

function _targetValue(
  target: Obj,
  keys: string[],
): { present: boolean; value: string | null } {
  for (const key of keys) {
    if (!(key in target)) continue;
    const value = target[key];
    if (value === null || value === undefined) return { present: true, value: 'null' };
    const text = _mergeScalar(value);
    if (text !== null) return { present: true, value: text };
  }
  return { present: false, value: null };
}

function _optionalValue(target: Obj, key: string): string | null {
  if (!(key in target)) return null;
  const value = target[key];
  if (value === null || value === undefined) return 'null';
  return _mergeScalar(value);
}

function _normalizedMergeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 解析 data 族目标中的单一实体，并按别名表规范化。 */
function _canonicalDataEntity(
  target: Obj,
  aliases: Record<string, string>,
): { entity: string | null; ambiguous: boolean } {
  let entity = _targetValue(target, ['id', 'entity', 'data_id']).value;
  if (entity === null) {
    const entities = target['entities'];
    if (Array.isArray(entities)) {
      if (entities.length === 1) entity = _mergeScalar(entities[0]);
      else if (entities.length > 1) return { entity: null, ambiguous: true };
    }
  }
  if (entity === null) return { entity: null, ambiguous: false };
  const alias = aliases[entity];
  return { entity: typeof alias === 'string' && alias ? alias : entity, ambiguous: false };
}

function _stateTransitionCore(target: Obj): string | null {
  const from = _targetValue(target, ['from', 'from_state']).value;
  const to = _targetValue(target, ['to', 'to_state']).value;
  const event = _targetValue(target, ['event']).value;
  if (from === null || to === null || event === null) return null;
  return `${from}|${event}|${to}`;
}

/** owner 的容忍取值：缺失、any 与 owner 在评审员/目录间可互换。 */
const _PERMISSION_OWNER_TOLERANT = new Set(['', 'any', 'owner']);

function _permissionRoleAction(target: Obj): {
  role: string | null;
  action: string | null;
} {
  return {
    role: _targetValue(target, ['role']).value,
    action: _targetValue(target, ['action']).value,
  };
}

function _normalizedOwner(value: string | null): string {
  if (value === null) return '';
  return value === 'self' ? 'owner' : value;
}

function _permissionOwnerCompatible(left: Obj, right: Obj): boolean {
  const a = _normalizedOwner(_optionalValue(left, 'owner'));
  const b = _normalizedOwner(_optionalValue(right, 'owner'));
  if (a === b) return true;
  return _PERMISSION_OWNER_TOLERANT.has(a) && _PERMISSION_OWNER_TOLERANT.has(b);
}

function _permissionTargetStateCompatible(left: Obj, right: Obj): boolean {
  const a = _optionalValue(left, 'target_state');
  const b = _optionalValue(right, 'target_state');
  if (a !== null && b !== null) return a === b;
  return true;
}

function _permissionDenyCompatible(reviewerTarget: Obj, catalogTarget: Obj): boolean {
  const reviewer = _permissionRoleAction(reviewerTarget);
  const catalog = _permissionRoleAction(catalogTarget);
  if (!reviewer.role || !reviewer.action) return false;
  if (reviewer.role !== catalog.role || reviewer.action !== catalog.action) return false;
  return (
    _permissionOwnerCompatible(reviewerTarget, catalogTarget) &&
    _permissionTargetStateCompatible(reviewerTarget, catalogTarget)
  );
}

/** 从 target 与 source_refs 中提取可解析的主对象（规则/需求）ID。 */
function _primaryObjectIds(target: Obj, sourceRefs: any): string[] {
  const ids = new Set<string>();
  for (const key of ['id', 'rule_id', 'requirement_id', 'rule']) {
    const value = _targetValue(target, [key]).value;
    if (value !== null && value !== 'null') ids.add(value);
  }
  for (const ref of Array.isArray(sourceRefs) ? sourceRefs : []) {
    if (!isDict(ref)) continue;
    for (const key of ['object_id', 'id', 'rule_id', 'requirement_id']) {
      const value = ref[key];
      if (typeof value === 'string' && value) ids.add(value);
    }
  }
  return [...ids].sort();
}

function _obligationIds(rows: Obj[]): string[] {
  return rows
    .map((row) => (typeof row['obligation_id'] === 'string' ? row['obligation_id'] : ''))
    .filter((id) => id !== '')
    .sort();
}

function _genericMergeCore(target: Obj): string {
  const parts: string[] = [];
  for (const key of Object.keys(target).sort()) {
    if (_REVIEW_MERGE_IGNORED.has(key)) continue;
    const value = target[key];
    if (value === null || value === undefined) {
      parts.push(`${key}=null`);
      continue;
    }
    if (typeof value === 'object') {
      parts.push(`${key}=${pyJsonDumps(value)}`);
      continue;
    }
    parts.push(`${key}=${pyStr(value)}`);
  }
  return parts.join('|');
}

function _review_merge_signature(
  family: string,
  target: any,
  coverageItem: string,
  canonicalKey: string | null,
  entityAliases: Record<string, string> = {},
): ReviewMergeSignature {
  const value = isDict(target) ? target : {};
  const optional: Obj = {};
  let core: string | null = null;
  let mergeable = false;

  const isAcceptanceCriterion =
    family === 'acceptance_criterion' || coverageItem === 'acceptance_criterion';

  if (family === 'requirement' || family === 'acceptance_criterion') {
    const id = _targetValue(value, ['id', 'requirement_id']).value;
    if (id && isAcceptanceCriterion) {
      core = `acceptance_criterion:${id}`;
      mergeable = true;
      const index = _optionalValue(value, 'index');
      if (index !== null) optional['index'] = index;
      const text =
        _optionalValue(value, 'acceptance_criterion') ??
        _optionalValue(value, 'text') ??
        _optionalValue(value, 'statement');
      if (text !== null) optional['text'] = _normalizedMergeText(text);
    } else if (id) {
      core = `requirement:${id}`;
      mergeable = true;
      const field = _optionalValue(value, 'field');
      if (field !== null) optional['field'] = field;
    }
  } else if (family === 'business_rule' || family === 'functional') {
    const rule = _targetValue(value, ['rule_id', 'rule', 'id']).value;
    const isRule =
      family === 'business_rule' ||
      coverageItem === 'business_rule' ||
      coverageItem === 'rule' ||
      value['type'] === 'business_rule';
    if (rule && isRule) {
      core = `rule:${rule}`;
      mergeable = true;
    } else {
      const generic = _genericMergeCore(value);
      if (generic) {
        core = `generic:${generic}`;
        mergeable = true;
      }
    }
  } else if (family === 'decision') {
    const rule = _targetValue(value, ['rule', 'rule_id']).value;
    if (rule) {
      core = `decision:${rule}`;
      mergeable = true;
    }
  } else if (family === 'permission') {
    const role = _targetValue(value, ['role']).value;
    const action = _targetValue(value, ['action']).value;
    if (role && action) {
      let owner = _optionalValue(value, 'owner') ?? '';
      // 评审员常用 self 表示主体自身，目录使用 owner。
      if (owner === 'self') owner = 'owner';
      core = `permission:${role}|${action}|owner=${owner}`;
      mergeable = true;
      const targetState = _optionalValue(value, 'target_state');
      if (targetState !== null) optional['target_state'] = targetState;
    }
  } else if (family === 'state') {
    if (coverageItem === 'state') {
      const state = _targetValue(value, ['state']).value;
      if (state !== null) {
        core = `state_node:${state}`;
        mergeable = true;
      }
    } else if (coverageItem === 'round_trip') {
      const from = _targetValue(value, ['from', 'from_state']).value;
      const to = _targetValue(value, ['to', 'to_state']).value;
      if (from !== null && to !== null) {
        // 评审员 path 是描述性文本，不参与语义合并键。
        core = `round_trip:${from}|${to}`;
        mergeable = true;
      }
    } else {
      const transitionCore = _stateTransitionCore(value);
      if (transitionCore !== null) {
        core = `state:${transitionCore}`;
        mergeable = true;
        const transition = _optionalValue(value, 'transition');
        if (transition !== null) optional['transition'] = transition;
      }
    }
  } else if (family === 'data') {
    const canonical = _canonicalDataEntity(value, entityAliases);
    const entity = canonical.entity;
    if (entity) {
      const parts = [`data:${entity}`];
      const field = _targetValue(value, ['field']).value;
      if (field !== null) parts.push(`field=${field}`);
      const constraint = _targetValue(value, ['constraint']).value;
      if (constraint !== null) parts.push(`constraint=${constraint}`);
      core = parts.join('|');
      mergeable = true;
    } else if (canonicalKey) {
      // 目标缺少实体时，评审员 canonical_key 仅可作为次级线索。
      core = `data:canonical:${canonicalKey}`;
      mergeable = true;
    }
  } else if (family === 'exception') {
    const operation = _targetValue(value, ['id', 'operation', 'input']).value;
    if (operation) {
      const parts = [`exception:${operation}`];
      const failureMode = _targetValue(value, ['failure_mode']).value;
      if (failureMode !== null) parts.push(`failure_mode=${failureMode}`);
      // 目录的 exception 义务以同一 rule/requirement 上的多条自由文本 exception
      // 区分；若不把文本纳入判别串，同一主对象下的不同 exception 会得到相同
      // merge key，导致去重候选混淆。义务 ID 已由 typed_target_key 纳入文本，
      // 这里让 merge key 与 ID 的口径保持一致。
      const exceptionText = _optionalValue(value, 'exception');
      if (exceptionText !== null) {
        parts.push(`exception_text=${_normalizedMergeText(exceptionText)}`);
      }
      core = parts.join('|');
      mergeable = true;
    }
  } else if (family === 'boundary') {
    const entity = _targetValue(value, ['id', 'field']).value;
    if (entity) {
      const parts = [`boundary:${entity}`];
      const field = _targetValue(value, ['field']).value;
      if (field !== null) parts.push(`field=${field}`);
      const constraint = _targetValue(value, ['constraint']).value;
      if (constraint !== null) parts.push(`constraint=${constraint}`);
      const boundary = _targetValue(value, ['boundary']).value;
      if (boundary !== null) parts.push(`boundary=${boundary}`);
      const amount = _targetValue(value, ['value']).value;
      if (amount !== null) parts.push(`value=${amount}`);
      core = parts.join('|');
      mergeable = true;
    }
  } else {
    const generic = _genericMergeCore(value);
    if (generic) {
      core = `generic:${generic}`;
      mergeable = true;
    }
  }

  if (core === null) {
    // 必需判别字段缺失：保留确定性键用于计算 ID，但不允许据此合并。
    const generic = _genericMergeCore(value);
    core = generic ? `unmergeable:${generic}` : 'unmergeable:empty';
  }
  return { core, optional, mergeable };
}

function _reviewGroupKey(
  family: string,
  dimensionId: string,
  coverageItem: string,
  core: string,
): string {
  return `${family}\u0000${dimensionId}\u0000${coverageItem}\u0000${core}`;
}

/**
 * 计算评审员目标的稳定合并键。必需判别字段缺失时返回 null。
 * 键包含 family、dimension_id 与 coverage_item，三者任一不同都不会合并。
 */
export function review_obligation_merge_key(
  family: string,
  target: any,
  dimensionId = '',
  coverageItem = '',
  canonicalKey: string | null = null,
  entityAliases: Record<string, string> = {},
): string | null {
  const signature = _review_merge_signature(
    family,
    target,
    coverageItem,
    canonicalKey,
    entityAliases,
  );
  if (!signature.mergeable) return null;
  return `${family}|${dimensionId}|${coverageItem}|${signature.core}`;
}

function _mergeOptionalCompatible(
  family: string,
  coverageItem: string,
  leftTarget: Obj,
  rightTarget: Obj,
  allowOneSidedAcceptanceCriterion = false,
): boolean {
  const left = _review_merge_signature(family, leftTarget, coverageItem, null).optional;
  const right = _review_merge_signature(family, rightTarget, coverageItem, null).optional;
  const isAcceptanceCriterion =
    family === 'acceptance_criterion' || coverageItem === 'acceptance_criterion';
  if (isAcceptanceCriterion) {
    const leftIndex = left['index'];
    const rightIndex = right['index'];
    if (leftIndex !== undefined && rightIndex !== undefined) return leftIndex === rightIndex;
    const leftText = left['text'];
    const rightText = right['text'];
    if (leftText !== undefined && rightText !== undefined) return leftText === rightText;
    // 双方都没有判别信息时可直接合并；一侧 index、另一侧文本时，
    // 只有在同槽位仅有一个目录候选（allowOneSided...）时才可判定等价。
    if (
      leftIndex === undefined &&
      rightIndex === undefined &&
      leftText === undefined &&
      rightText === undefined
    ) {
      return true;
    }
    return allowOneSidedAcceptanceCriterion;
  }
  for (const key of Object.keys(left)) {
    if (!(key in right)) continue;
    if (left[key] !== right[key]) return false;
  }
  return true;
}

function _normalizedRiskTier(value: any): string {
  const tier = pyStr(value).toUpperCase();
  return tier in TIER_RANK ? tier : 'MEDIUM';
}

/** 非空 pending_info 才代表评审员标注的信息缺口。 */
function _pendingInfoValue(value: any): any | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.trim() ? value : null;
  if (Array.isArray(value)) return value.length > 0 ? value : null;
  if (isDict(value)) return Object.keys(value).length > 0 ? value : null;
  return null;
}

function _pendingInfoQuestion(value: any): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => (typeof item === 'string' ? item : _pendingInfoQuestion(item)))
      .filter((item) => item);
    return parts.length > 0 ? parts.join('；') : '评审员标注信息缺口，请补充后再处置。';
  }
  if (isDict(value)) {
    const missing = pyOr(value['missing_field'], value['missing']);
    const owner = value['owner'];
    const blocking = pyOr(value['blocking'], value['blocking_level']);
    const parts: string[] = [];
    if (pyTruthy(missing)) parts.push(`缺少 ${pyStr(missing)}`);
    if (pyTruthy(owner)) parts.push(`责任人 ${pyStr(owner)}`);
    if (pyTruthy(blocking)) parts.push(`阻塞等级 ${pyStr(blocking)}`);
    if (parts.length > 0) return parts.join('，');
  }
  return '评审员标注信息缺口，请补充后再处置。';
}

function _mergePendingInfo(existing: any, incoming: any): any {
  if (existing === null || existing === undefined) return incoming;
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const merged: any[] = [...existing];
    for (const item of incoming) {
      if (!merged.some((candidate) => canonicalJson(candidate) === canonicalJson(item))) {
        merged.push(item);
      }
    }
    return merged;
  }
  if (isDict(existing) && isDict(incoming)) return { ...existing, ...incoming };
  return canonicalJson(existing) === canonicalJson(incoming) ? existing : [existing, incoming];
}

function _reviewObligationIdentity(row: Obj): {
  family: string;
  dimensionId: string;
  coverageItem: string;
} {
  const family =
    typeof row['family'] === 'string' && row['family'] ? row['family'] : 'reviewer';
  return {
    family,
    dimensionId: typeof row['dimension_id'] === 'string' ? row['dimension_id'] : '',
    coverageItem:
      typeof row['coverage_item'] === 'string' && row['coverage_item']
        ? row['coverage_item']
        : 'unknown',
  };
}

export function merge_reviewer_obligations(
  ledger: Obj,
  reviewObligations: Obj,
  options: MergeReviewerOptions = {},
): Obj {
  const result: Obj = isDict(ledger) ? _json_copy(ledger) : {};
  const obligations = _dicts(result['obligations']).map((obligation) => _normalize_obligation(obligation));
  const entityAliases = isDict(options.entityAliases) ? options.entityAliases : {};
  const catalogObligations: Obj[] = [];
  const byId = new Map<string, Obj>();
  const byMergeKey = new Map<string, Obj[]>();
  const byReviewerSlug = new Map<string, Obj>();
  const bySlot = new Map<string, Obj[]>();

  const slotKey = (family: string, dimensionId: string, coverageItem: string): string =>
    `${family}\u0000${dimensionId}\u0000${coverageItem}`;

  const indexObligation = (obligation: Obj): void => {
    if (pyTruthy(obligation['obligation_id'])) {
      byId.set(pyStr(obligation['obligation_id']), obligation);
    }
    // 已追加的评审员义务保留原占位 ID，重复运行同一评审产物时可据此幂等合并。
    if (typeof obligation['reviewer_obligation_id'] === 'string' && obligation['reviewer_obligation_id']) {
      byReviewerSlug.set(obligation['reviewer_obligation_id'], obligation);
    }
    const identity = _reviewObligationIdentity(obligation);
    // 同槽位候选只取目录侧义务，避免已追加的评审员行抬高歧义计数。
    if (obligation['origin'] !== 'reviewer') {
      catalogObligations.push(obligation);
      const key = slotKey(identity.family, identity.dimensionId, identity.coverageItem);
      const bucket = bySlot.get(key);
      if (bucket) bucket.push(obligation);
      else bySlot.set(key, [obligation]);
    }
    const canonicalKey =
      typeof obligation['canonical_key'] === 'string' ? obligation['canonical_key'] : null;
    const signature = _review_merge_signature(
      identity.family,
      obligation['target'],
      identity.coverageItem,
      canonicalKey,
      entityAliases,
    );
    if (!signature.mergeable) return;
    const key = _reviewGroupKey(
      identity.family,
      identity.dimensionId,
      identity.coverageItem,
      signature.core,
    );
    const bucket = byMergeKey.get(key);
    if (bucket) bucket.push(obligation);
    else byMergeKey.set(key, [obligation]);
  };
  for (const obligation of obligations) indexObligation(obligation);

  const stats: ReviewMergeStats = {
    added: 0,
    merged: 0,
    conflicts: 0,
    skipped: 0,
    potential_duplicates: 0,
    rows: [],
    id_map: {},
    warnings: [],
  };

  const rows = isDict(reviewObligations) ? reviewObligations['obligations'] : null;
  const inputRows = Array.isArray(rows) ? rows : [];

  inputRows.forEach((row: any, index: number) => {
    if (!isDict(row)) {
      stats.skipped += 1;
      stats.rows.push({
        index,
        reviewer_obligation_id: null,
        obligation_id: null,
        action: 'skipped',
        conflict: false,
        reason: 'not_an_object',
      });
      return;
    }
    const originalId =
      typeof row['obligation_id'] === 'string' && row['obligation_id']
        ? row['obligation_id']
        : null;
    // target 是 schema 必填且必须非空；空目标会产生非法台账，直接跳过。
    const target = row['target'];
    if (!isDict(target) || Object.keys(target).length === 0) {
      stats.skipped += 1;
      stats.rows.push({
        index,
        reviewer_obligation_id: originalId,
        obligation_id: null,
        action: 'skipped',
        conflict: false,
        reason: 'empty_target',
      });
      return;
    }

    const identity = _reviewObligationIdentity(row);
    const canonicalKey =
      typeof row['canonical_key'] === 'string' ? row['canonical_key'] : null;
    const signature = _review_merge_signature(
      identity.family,
      target,
      identity.coverageItem,
      canonicalKey,
      entityAliases,
    );
    const slot =
      bySlot.get(slotKey(identity.family, identity.dimensionId, identity.coverageItem)) ?? [];

    const makeWarning = (type: string, reason: string, candidates: Obj[]): Obj => ({
      type,
      reviewer_obligation_id: originalId,
      family: identity.family,
      dimension_id: identity.dimensionId,
      coverage_item: identity.coverageItem,
      reason,
      candidate_obligation_ids: _obligationIds(candidates),
    });

    let existing = originalId !== null ? byId.get(originalId) : undefined;
    if (existing === undefined && originalId !== null) {
      existing = byReviewerSlug.get(originalId);
    }
    let exactCandidates: Obj[] = [];
    let exactBucket: Obj[] = [];
    if (existing === undefined && signature.mergeable) {
      const key = _reviewGroupKey(
        identity.family,
        identity.dimensionId,
        identity.coverageItem,
        signature.core,
      );
      const bucket = byMergeKey.get(key) ?? [];
      exactBucket = bucket;
      const isAcceptanceCriterion =
        identity.family === 'acceptance_criterion' ||
        identity.coverageItem === 'acceptance_criterion';
      exactCandidates = bucket.filter((candidate) =>
        _mergeOptionalCompatible(
          identity.family,
          identity.coverageItem,
          target,
          isDict(candidate['target']) ? candidate['target'] : {},
          // 同槽位只有一个 AC 目录行时，index 与文本表示可判定为同一义务。
          isAcceptanceCriterion && bucket.length === 1,
        ),
      );
      if (exactCandidates.length === 1) existing = exactCandidates[0];
    }

    let warning: Obj | null = null;
    if (existing === undefined) {
      if (identity.family === 'permission') {
        const roleAction = _permissionRoleAction(target);
        if (roleAction.role && roleAction.action) {
          const isDeny =
            identity.dimensionId === 'DENY' || identity.coverageItem === 'deny';
          if (isDeny) {
            const denyCandidates = slot.filter((candidate) =>
              _permissionDenyCompatible(
                target,
                isDict(candidate['target']) ? candidate['target'] : {},
              ),
            );
            if (denyCandidates.length === 1) existing = denyCandidates[0];
            else if (denyCandidates.length > 1) {
              warning = makeWarning('potential_duplicate', 'ambiguous_candidates', denyCandidates);
            }
          }
          if (existing === undefined && warning === null && slot.length === 1) {
            const catalogTarget = isDict(slot[0]['target']) ? slot[0]['target'] : {};
            const catalogRoleAction = _permissionRoleAction(catalogTarget);
            // 目录泛化行（无 role/action）在同槽位唯一时按槽位合并。
            if (!catalogRoleAction.role && !catalogRoleAction.action) {
              existing = slot[0];
            }
          }
          if (existing === undefined && warning === null && slot.length === 0) {
            // 评审员 ALLOW 与目录 DENY 意图相反，绝不自动合并，只记录意图冲突。
            const denyCandidates = catalogObligations.filter((candidate) => {
              const candidateIdentity = _reviewObligationIdentity(candidate);
              if (candidateIdentity.family !== 'permission') return false;
              if (
                !(
                  candidateIdentity.dimensionId === 'DENY' ||
                  candidateIdentity.coverageItem === 'deny'
                )
              ) {
                return false;
              }
              const catalogTarget = isDict(candidate['target']) ? candidate['target'] : {};
              const catalogRoleAction = _permissionRoleAction(catalogTarget);
              return (
                catalogRoleAction.role === roleAction.role &&
                catalogRoleAction.action === roleAction.action
              );
            });
            if (denyCandidates.length > 0) {
              warning = makeWarning('intent_conflict', 'intent_conflict', denyCandidates);
            }
          }
        }
      } else if (identity.family === 'decision') {
        const rule = _targetValue(target, ['rule', 'rule_id']).value;
        if (rule === null) {
          if (slot.length === 1) existing = slot[0];
          else if (slot.length === 0) {
            warning = makeWarning('no_catalog_slot', 'no_catalog_slot', []);
          } else {
            warning = makeWarning('potential_duplicate', 'ambiguous_candidates', slot);
          }
        }
      } else if (identity.family === 'data') {
        const canonical = _canonicalDataEntity(target, entityAliases);
        if (canonical.entity !== null) {
          const entityCandidates = slot.filter((candidate) => {
            const catalogTarget = isDict(candidate['target']) ? candidate['target'] : {};
            return (
              _canonicalDataEntity(catalogTarget, entityAliases).entity ===
              canonical.entity
            );
          });
          if (entityCandidates.length === 1) {
            existing = entityCandidates[0];
          } else if (entityCandidates.length > 1) {
            warning = makeWarning('ambiguous_entity', 'ambiguous_entity', entityCandidates);
          } else {
            const mismatched = catalogObligations.filter((candidate) => {
              const candidateIdentity = _reviewObligationIdentity(candidate);
              if (candidateIdentity.family !== 'data') return false;
              if (candidateIdentity.dimensionId !== identity.dimensionId) return false;
              if (candidateIdentity.coverageItem === identity.coverageItem) return false;
              const catalogTarget = isDict(candidate['target']) ? candidate['target'] : {};
              return (
                _canonicalDataEntity(catalogTarget, entityAliases).entity ===
                canonical.entity
              );
            });
            if (mismatched.length > 0) {
              warning = makeWarning(
                'coverage_item_mismatch',
                'coverage_item_mismatch',
                mismatched,
              );
            }
          }
        } else if (canonical.ambiguous || slot.length > 0) {
          // 多实体目标即使没有同槽位候选也必须显式标记歧义。
          warning = makeWarning('ambiguous_entity', 'ambiguous_entity', slot);
        }
      } else if (
        identity.family === 'state' &&
        identity.coverageItem === 'transition_invalid'
      ) {
        // 评审员标记为 invalid 的迁移在目录中记为 valid+guard，维度语义冲突，
        // 不自动合并；记录 guard 候选供人工复核。
        const transitionCore = _stateTransitionCore(target);
        if (transitionCore !== null) {
          const guards = catalogObligations.filter((candidate) => {
            const candidateIdentity = _reviewObligationIdentity(candidate);
            if (candidateIdentity.family !== 'state') return false;
            if (
              !(
                candidateIdentity.coverageItem === 'guard' ||
                candidateIdentity.dimensionId === 'GUARD'
              )
            ) {
              return false;
            }
            const catalogTarget = isDict(candidate['target']) ? candidate['target'] : {};
            return _stateTransitionCore(catalogTarget) === transitionCore;
          });
          if (guards.length > 0) {
            warning = makeWarning('dimension_conflict', 'dimension_conflict', guards);
          }
        }
      } else if (identity.family === 'exception') {
        // 只在主对象（规则/需求）可无歧义解析时合并；否则只记录同槽位候选。
        const primaryIds = _primaryObjectIds(target, row['source_refs']);
        if (primaryIds.length > 0) {
          const matches = slot.filter((candidate) => {
            const catalogTarget = isDict(candidate['target']) ? candidate['target'] : {};
            const unit = _targetValue(
              catalogTarget,
              ['id', 'rule', 'rule_id', 'requirement_id'],
            ).value;
            return unit !== null && primaryIds.includes(unit);
          });
          if (matches.length === 1) existing = matches[0];
          else if (matches.length > 1) {
            warning = makeWarning('potential_duplicate', 'ambiguous_candidates', matches);
          }
        }
        if (existing === undefined && warning === null && slot.length > 0) {
          warning = makeWarning('potential_duplicate', 'ambiguous_candidates', slot);
        }
      }

      if (existing === undefined && warning === null) {
        if (exactCandidates.length > 1) {
          warning = makeWarning(
            'potential_duplicate',
            'ambiguous_candidates',
            exactCandidates,
          );
        } else if (exactBucket.length > 0) {
          // 同核心键候选更精确，优先于整个槽位的候选。
          warning = makeWarning(
            'potential_duplicate',
            'ambiguous_candidates',
            exactBucket,
          );
        } else if (slot.length > 0) {
          warning = makeWarning(
            'potential_duplicate',
            signature.mergeable
              ? 'ambiguous_candidates'
              : 'missing_required_discriminators',
            slot,
          );
        }
      }
    }

    if (existing !== undefined) {
      existing['source_refs'] = _merge_source_refs(
        existing['source_refs'],
        row['source_refs'],
      );
      const existingTier = _normalizedRiskTier(existing['risk_level']);
      const incomingTier = _normalizedRiskTier(row['risk_level']);
      const conflict = existingTier !== incomingTier;
      if (conflict) {
        stats.conflicts += 1;
        const existingRank = TIER_RANK[existingTier] ?? -1;
        const incomingRank = TIER_RANK[incomingTier] ?? -1;
        if (incomingRank > existingRank) existing['risk_level'] = incomingTier;
      }
      const incomingPending = _pendingInfoValue(row['pending_info']);
      if (incomingPending !== null) {
        existing['pending_info'] = _mergePendingInfo(
          existing['pending_info'],
          incomingPending,
        );
        const currentTier = _normalizedRiskTier(existing['risk_level']);
        const currentStatus = pyStr(existing['status']);
        if (
          ['CRITICAL', 'HIGH'].includes(currentTier) &&
          ['covered', 'point_covered'].includes(currentStatus)
        ) {
          const question = _pendingInfoQuestion(incomingPending);
          existing['status'] = 'pending';
          existing['question'] = question;
          existing['disposition'] = {
            requested: 'pending',
            rationale: '',
            question,
          };
        }
      }
      stats.merged += 1;
      const canonicalId = pyStr(existing['obligation_id']);
      stats.rows.push({
        index,
        reviewer_obligation_id: originalId,
        obligation_id: canonicalId,
        action: 'merged',
        conflict,
      });
      if (originalId !== null) stats.id_map[originalId] = canonicalId;
      return;
    }

    if (warning !== null) {
      stats.warnings.push(warning);
      if (warning['type'] === 'potential_duplicate') {
        stats.potential_duplicates += 1;
      }
    }

    const obligation = _normalize_obligation(row);
    obligation['origin'] = 'reviewer';
    if (typeof row['family'] !== 'string' || !row['family']) obligation['family'] = 'reviewer';
    obligation['covered_by'] = { test_point_ids: [], test_case_ids: [] };
    const scopeExclusion = matching_scope_exclusion(
      Array.isArray(options.scopeExclusions) ? options.scopeExclusions : [],
      identity.family,
      identity.dimensionId,
    );
    const pendingInfo = _pendingInfoValue(row['pending_info']);
    if (scopeExclusion !== null) {
      // strategy 明确 out_of_scope 的义务不进入 pending/uncovered，而是提议 N/A。
      obligation['status'] = 'not_applicable_proposed';
      obligation['disposition'] = scope_exclusion_disposition(scopeExclusion);
      delete obligation['question'];
    } else if (pendingInfo !== null) {
      // 评审员标注的是信息缺口，不是“设计侧漏写测试”；必须保持 pending 语义。
      const question = _pendingInfoQuestion(pendingInfo);
      obligation['status'] = 'pending';
      obligation['pending_info'] = pendingInfo;
      obligation['question'] = question;
      obligation['disposition'] = {
        requested: 'pending',
        rationale: '',
        question,
      };
    } else {
      obligation['status'] = 'uncovered';
      obligation['disposition'] = null;
    }
    let canonicalId = compute_obligation_id(
      identity.family,
      signature.core,
      identity.dimensionId,
      identity.coverageItem,
    );
    // 哈希碰撞时保持 ID 唯一且确定性。
    if (byId.has(canonicalId)) {
      let suffix = 2;
      while (byId.has(`${canonicalId}-${suffix}`)) suffix += 1;
      canonicalId = `${canonicalId}-${suffix}`;
    }
    obligation['obligation_id'] = canonicalId;
    if (originalId !== null) obligation['reviewer_obligation_id'] = originalId;
    obligations.push(obligation);
    indexObligation(obligation);
    stats.added += 1;
    stats.rows.push({
      index,
      reviewer_obligation_id: originalId,
      obligation_id: canonicalId,
      action: 'added',
      conflict: false,
    });
    if (originalId !== null) stats.id_map[originalId] = canonicalId;
  });

  obligations.sort((left, right) => compareTuple(
    pyOr(left['family'], ''),
    typed_target_key(pyOr(left['target'], {})),
    pyOr(left['dimension_id'], ''),
    pyOr(left['coverage_item'], ''),
    pyOr(right['family'], ''),
    typed_target_key(pyOr(right['target'], {})),
    pyOr(right['dimension_id'], ''),
    pyOr(right['coverage_item'], ''),
  ));
  result['obligations'] = obligations;
  result['summary'] = _ledger_summary(obligations);
  result['gaps'] = _ledger_gaps(obligations);
  options.onResult?.(stats);
  return result;
}

export function merge_risk_obligations(
  ledger: Obj,
  artifacts: Obj,
  catalog: Obj,
): [Obj, Obj] {
  const sourceArtifacts = isDict(artifacts) ? artifacts : {};
  const filtered: Obj = {};
  for (const [key, value] of Object.entries(sourceArtifacts)) {
    if (key.startsWith('coverage_')) continue;
    if (['run', 'run_json', 'run_manifest', 'run_metadata'].includes(key)) continue;
    filtered[key] = value;
  }
  const fresh = derive_obligations(filtered, catalog);

  const result: Obj = isDict(ledger) ? _json_copy(ledger) : {};
  const obligations = _dicts(result['obligations']).map((obligation) => _normalize_obligation(obligation));
  const index = new Map<string, Obj>();
  for (const obligation of obligations) {
    if (pyTruthy(obligation['obligation_id'])) {
      index.set(pyStr(obligation['obligation_id']), obligation);
    }
  }
  let added = 0;
  const raised: string[] = [];
  for (const obligation of fresh) {
    const obligationId = pyStr(pyOr(obligation['obligation_id'], ''));
    if (!obligationId) continue;
    const existing = index.get(obligationId);
    if (existing === undefined) {
      obligations.push(_json_copy(obligation));
      index.set(obligationId, obligations[obligations.length - 1]);
      added += 1;
      continue;
    }
    const oldRank = TIER_RANK[pyStr(pyOr(existing['risk_level'], '')).toUpperCase()] ?? -1;
    const newTier = pyStr(pyOr(obligation['risk_level'], '')).toUpperCase();
    const newRank = TIER_RANK[newTier] ?? -1;
    if (newRank > oldRank) {
      existing['risk_level'] = newTier;
      existing['required_evidence'] = _json_copy(pyOr(obligation['required_evidence'], []));
      if ('expected_values' in obligation) {
        existing['expected_values'] = _json_copy(obligation['expected_values']);
      }
      raised.push(obligationId);
    }
    existing['source_refs'] = _merge_source_refs(
      existing['source_refs'],
      obligation['source_refs'],
    );
  }

  obligations.sort((left, right) => compareTuple(
    pyOr(left['family'], ''),
    typed_target_key(pyOr(left['target'], {})),
    pyOr(left['dimension_id'], ''),
    pyOr(left['coverage_item'], ''),
    pyOr(right['family'], ''),
    typed_target_key(pyOr(right['target'], {})),
    pyOr(right['dimension_id'], ''),
    pyOr(right['coverage_item'], ''),
  ));
  result['obligations'] = obligations;
  result['summary'] = _ledger_summary(obligations);
  result['gaps'] = _ledger_gaps(obligations);
  if (!Array.isArray(result['exclusions'])) result['exclusions'] = collect_exclusions(filtered);
  return [result, {
    added,
    raised: [...raised].sort(compareStrings),
    total: obligations.length,
  }];
}

function compareStrings(left: any, right: any): number {
  const a = pyStr(left);
  const b = pyStr(right);
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareTuple(...values: any[]): number {
  const half = values.length / 2;
  for (let index = 0; index < half; index += 1) {
    const left = values[index];
    const right = values[index + half];
    const comparison = compareStrings(left, right);
    if (comparison !== 0) return comparison;
  }
  return 0;
}
