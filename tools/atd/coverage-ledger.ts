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

export function _disposition_confirmed(disposition: Obj): boolean {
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
    } else if (isDict(disposition) && disposition['requested_disposition'] === 'not_applicable') {
      if (['LOW', 'MEDIUM'].includes(riskLevel) && _disposition_confirmed(disposition)) {
        status = 'not_applicable';
      } else {
        status = 'not_applicable_proposed';
      }
    } else if (
      (isDict(disposition) && disposition['requested_disposition'] === 'pending') ||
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
      const rationale = isDict(disposition) ? disposition['rationale'] : null;
      const dispositionQuestion = isDict(disposition) ? disposition['question'] : null;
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
        rationale: pyStr(pyOr(isDict(disposition) ? disposition['rationale'] : '', '')),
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

export function merge_reviewer_obligations(ledger: Obj, reviewObligations: Obj): Obj {
  const result: Obj = isDict(ledger) ? _json_copy(ledger) : {};
  const obligations = _dicts(result['obligations']).map((obligation) => _normalize_obligation(obligation));
  const index = new Map<string, Obj>();
  for (const obligation of obligations) {
    if (pyTruthy(obligation['obligation_id'])) {
      index.set(pyStr(obligation['obligation_id']), obligation);
    }
  }
  const rows = isDict(reviewObligations) ? reviewObligations['obligations'] : null;
  for (const row of _dicts(rows)) {
    const obligationId = row['obligation_id'];
    if (typeof obligationId !== 'string' || !obligationId) continue;
    // target 是 schema 必填且必须非空；空目标会产生非法台账，直接跳过。
    const target = row['target'];
    if (!isDict(target) || Object.keys(target).length === 0) continue;
    const existing = index.get(obligationId);
    if (existing !== undefined) {
      existing['source_refs'] = _merge_source_refs(
        existing['source_refs'],
        row['source_refs'],
      );
      continue;
    }
    const obligation = _normalize_obligation(row);
    obligation['origin'] = 'reviewer';
    if (typeof row['family'] !== 'string' || !row['family']) obligation['family'] = 'reviewer';
    obligation['status'] = 'uncovered';
    obligation['covered_by'] = { test_point_ids: [], test_case_ids: [] };
    obligation['disposition'] = null;
    obligations.push(obligation);
    index.set(obligationId, obligation);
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
