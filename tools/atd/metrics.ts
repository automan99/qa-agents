/** 确定性的设计与变更质量指标。 */
import { coverage_metrics as _coverage_metrics } from './coverage.js';
import { markFloatField } from './coverage-ledger.js';
import { Obj, isDict, pyEqual, pyOr, pyRound, pyStr, pyTruthy } from './coverage-core.js';

const _RISK_WEIGHTS: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
const _HIGH_RISK = new Set(['CRITICAL', 'HIGH']);
// spec §9.3.2：近似重复 Jaccard 告警阈值（仅 warning，不自动失败）。
export const NEAR_DUPLICATE_JACCARD = 0.85;
const _TOKEN_PATTERN = /[a-z0-9_]+|[一-鿿]/g;

function _text_tokens(value: any): Set<string> {
  if (typeof value === 'string') {
    return new Set(value.toLowerCase().match(_TOKEN_PATTERN) ?? []);
  }
  if (isDict(value)) {
    const tokens = new Set<string>();
    for (const item of Object.values(value)) {
      for (const token of _text_tokens(item)) tokens.add(token);
    }
    return tokens;
  }
  if (Array.isArray(value)) {
    const tokens = new Set<string>();
    for (const item of value) {
      for (const token of _text_tokens(item)) tokens.add(token);
    }
    return tokens;
  }
  if ((typeof value === 'number' && typeof value !== 'boolean') || typeof value === 'bigint') {
    return new Set([pyStr(value)]);
  }
  return new Set();
}

function _case_tokens(testCase: Obj): Set<string> {
  const tokens = _text_tokens(testCase['steps']);
  for (const token of _text_tokens(testCase['expected_results'])) tokens.add(token);
  return tokens;
}

export function near_duplicate_warnings(
  cases: Obj[],
  threshold = NEAR_DUPLICATE_JACCARD,
): number {
  const tokenSets = cases
    .map((testCase) => _case_tokens(testCase))
    .filter((tokens) => tokens.size > 0);
  let warnings = 0;
  tokenSets.forEach((left, index) => {
    for (const right of tokenSets.slice(index + 1)) {
      const union = new Set([...left, ...right]);
      if (union.size === 0) continue;
      let intersection = 0;
      for (const token of left) if (right.has(token)) intersection += 1;
      if (intersection / union.size + 1e-9 >= threshold) warnings += 1;
    }
  });
  return warnings;
}

// 九项质量自检的机器可校验键；缺任一键即视为未通过。
const _QUALITY_SELF_CHECK_KEYS = [
  'correctness',
  'feasibility',
  'necessity',
  'understandability',
  'traceability',
  'consistency',
  'precision',
  'completeness',
  'conciseness',
];
const _NA_STATUSES = new Set(['not_applicable', 'not_applicable_proposed']);
const _WAIVER_HOLDING_STATUSES = new Set(['waived', ..._NA_STATUSES]);

function _rows(artifacts: Obj, artifactType: string, field: string): Obj[] {
  const artifact = artifacts[artifactType];
  if (!isDict(artifact)) return [];
  const rows = artifact[field] ?? [];
  if (!Array.isArray(rows)) return [];
  return rows.filter(isDict);
}

function _ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0.0;
  return pyRound(numerator / denominator, 4);
}

function _parse_timestamp(value: any): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let text = value.trim();
  if (text.endsWith('Z')) text = text.slice(0, -1) + '+00:00';
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?([+-]\d{2}:?\d{2})?$/.exec(text);
  if (match === null) return null;
  const [, year, month, day, hour = '00', minute = '00', second = '00', fraction = '', zone = ''] = match;
  const normalizedZone = zone === ''
    ? 'Z'
    : zone.includes(':') ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const milliseconds = fraction ? fraction.slice(0, 3).padEnd(3, '0') : '000';
  const parsed = new Date(
    `${year}-${month}-${day}T${hour}:${minute}:${second}.${milliseconds}${normalizedZone}`,
  );
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function _waiver_rows(artifacts: Obj): Obj[] {
  const rows: Obj[] = [];
  for (const key of ['coverage_waiver', 'coverage_waiver_ir', 'waiver', 'waivers']) {
    const value = artifacts[key];
    if (isDict(value)) {
      const nested = value['waivers'];
      if (Array.isArray(nested)) {
        rows.push(...nested.filter(isDict));
      } else if (pyTruthy(value['waiver_id'])) {
        rows.push(value);
      }
    } else if (Array.isArray(value)) {
      rows.push(...value.filter(isDict));
    }
  }
  return rows;
}

function _approved_waivers(artifacts: Obj): [Map<string, Obj>, Set<string>] {
  const byObligation = new Map<string, Obj>();
  const waiverIds = new Set<string>();
  for (const row of _waiver_rows(artifacts)) {
    if (!(pyTruthy(row['approved_by']) || pyTruthy(row['approved_at']))) continue;
    const obligationId = row['obligation_id'];
    if (typeof obligationId === 'string' && obligationId && !byObligation.has(obligationId)) {
      byObligation.set(obligationId, row);
    }
    const waiverId = row['waiver_id'];
    if (typeof waiverId === 'string' && waiverId) waiverIds.add(waiverId);
  }
  return [byObligation, waiverIds];
}

function _waiver_metrics(ledger: Obj, artifacts: Obj): Obj {
  let obligations = ledger['obligations'];
  if (!Array.isArray(obligations)) obligations = [];
  const [approvedByObligation] = _approved_waivers(artifacts);

  const held: { obligation: Obj; waiver: Obj }[] = [];
  for (const row of obligations) {
    if (!isDict(row)) continue;
    if (!_WAIVER_HOLDING_STATUSES.has(row['status'])) continue;
    const disposition = isDict(row['disposition']) ? row['disposition'] : {};
    const obligationId = row['obligation_id'];
    const waiver = obligationId ? approvedByObligation.get(pyStr(obligationId)) : undefined;
    if (!pyTruthy(disposition['waiver_id']) && waiver === undefined) continue;
    held.push({ obligation: row, waiver: waiver ?? {} });
  }

  const byRisk: Record<string, number> = {};
  for (const item of held) {
    const risk = pyStr(pyOr(item.obligation['risk_level'], 'UNKNOWN'));
    byRisk[risk] = (byRisk[risk] ?? 0) + 1;
  }

  const details: Obj[] = [];
  for (const item of held) {
    const obligation = item.obligation;
    const disposition = isDict(obligation['disposition']) ? obligation['disposition'] : {};
    const waiver = item.waiver;
    details.push({
      approved_at: pyOr(waiver['approved_at'], disposition['approved_at']),
      expires_at: pyOr(disposition['expires_at'], waiver['expires_at']),
    });
  }

  let reference = _parse_timestamp(ledger['created_at']);
  if (reference !== null && reference.getUTCFullYear() <= 1970) {
    // epoch 是占位生成时间，不能作为 waiver 年龄基线。
    reference = null;
  }
  if (reference === null) {
    const approved = details
      .map((item) => _parse_timestamp(item['approved_at']))
      .filter((item): item is Date => item !== null);
    approved.sort((left, right) => left.getTime() - right.getTime());
    reference = approved.length > 0 ? approved[approved.length - 1] : null;
  }

  let maxAgeDays = 0;
  let expiring = 0;
  if (reference !== null) {
    for (const item of details) {
      const approved = _parse_timestamp(item['approved_at']);
      if (approved !== null) {
        const age = Math.floor((reference.getTime() - approved.getTime()) / 86400000);
        maxAgeDays = Math.max(maxAgeDays, age);
      }
      const expires = _parse_timestamp(item['expires_at']);
      if (expires !== null) {
        const remaining = (expires.getTime() - reference.getTime()) / 86400000;
        if (remaining >= 0 && remaining <= 30) expiring += 1;
      }
    }
  }

  const sortedRisk: Record<string, number> = {};
  for (const key of Object.keys(byRisk).sort()) sortedRisk[key] = byRisk[key];
  return {
    waiver_count_by_risk: sortedRisk,
    // 负年龄（时钟漂移/未来时间）按 0 处理。
    waiver_age_days_max: Math.max(maxAgeDays, 0),
    waivers_expiring_within_30d: expiring,
  };
}

function _self_check_status(value: any): string {
  if (isDict(value)) return pyStr(pyOr(value['status'], '')).toLowerCase();
  return pyStr(pyOr(value, '')).toLowerCase();
}

function _case_quality_pass_rate(cases: Obj[]): number {
  const checked = cases
    .map((testCase) => testCase['quality_self_check'])
    .filter(isDict);
  if (checked.length === 0) return 1.0;
  let passing = 0;
  for (const checks of checked) {
    if (!_QUALITY_SELF_CHECK_KEYS.every((key) => key in checks)) continue;
    if (_QUALITY_SELF_CHECK_KEYS.every((key) => _self_check_status(checks[key]) === 'pass')) {
      passing += 1;
    }
  }
  return _ratio(passing, checked.length);
}

function _risk_closure_weighted(
  obligations: Obj[],
  approvedByObligation: Map<string, Obj>,
): number {
  let weightTotal = 0;
  let weightClosed = 0;
  for (const obligation of obligations) {
    const risk = pyStr(pyOr(obligation['risk_level'], '')).toUpperCase();
    if (!_HIGH_RISK.has(risk)) continue;
    const weight = _RISK_WEIGHTS[risk];
    weightTotal += weight;
    const status = obligation['status'];
    let closed = status === 'covered' || status === 'waived';
    if (!closed && _NA_STATUSES.has(status)) {
      const disposition = isDict(obligation['disposition']) ? obligation['disposition'] : {};
      const obligationId = pyStr(pyOr(obligation['obligation_id'], ''));
      closed = pyTruthy(disposition['waiver_id']) || approvedByObligation.has(obligationId);
    }
    if (closed) weightClosed += weight;
  }
  if (weightTotal <= 0) return 1.0;
  return pyRound(weightClosed / weightTotal, 4);
}

function _coverage_profile(artifacts: Obj): string | null {
  for (const key of ['coverage_profile', 'run', 'run_manifest', 'run_json', 'run_metadata']) {
    const row = artifacts[key];
    if (typeof row === 'string' && key === 'coverage_profile') return row;
    if (isDict(row)) {
      const value = pyOr(row['coverage_profile'], row['profile']);
      if (typeof value === 'string') return value;
    }
  }
  return null;
}

function _requires_ledger(artifacts: Obj): boolean {
  const profile = _coverage_profile(artifacts);
  if (profile === 'legacy') return false;
  if (pyTruthy(profile)) return true;
  const testCaseIr = artifacts['test_case_ir'];
  return isDict(testCaseIr) && pyStr(testCaseIr['schema_version']) === '2.0';
}

function _obligation_metrics(artifacts: Obj, cases: Obj[]): Obj {
  const ledger = artifacts['coverage_obligation_ir'];
  const metrics: Obj = {
    obligation_total: 0,
    obligation_disposition_completeness: 1.0,
    point_obligation_coverage: 1.0,
    obligation_evidence_coverage: 1.0,
    tuple_coverage: 1.0,
    obligation_coverage_by_family: {},
    obligation_coverage_by_risk_tier: {},
    risk_coverage_weighted: 1.0,
    risk_closure_weighted: 1.0,
    critical_obligation_evidence_coverage: 1.0,
    stale_obligations: 0,
    reviewer_obligations_added: 0,
    reviewer_obligations_unaddressed: 0,
    waiver_count_by_risk: {},
    waiver_age_days_max: 0,
    waivers_expiring_within_30d: 0,
    case_quality_machine_checks_pass_rate: _case_quality_pass_rate(cases),
  };
  // Python 侧这些指标是 float，即使为 0/1 也输出 0.0/1.0。
  for (const key of [
    'obligation_disposition_completeness',
    'point_obligation_coverage',
    'obligation_evidence_coverage',
    'tuple_coverage',
    'risk_coverage_weighted',
    'risk_closure_weighted',
    'critical_obligation_evidence_coverage',
    'case_quality_machine_checks_pass_rate',
  ]) {
    markFloatField(metrics, key);
  }
  if (!isDict(ledger)) {
    if (_requires_ledger(artifacts)) {
      // obligation-v1 缺少台账不是“没有对象可覆盖”，而是治理缺口：
      // 覆盖率类指标归零，避免 eval 用默认 1.0 静默通过。
      for (const key of [
        'obligation_disposition_completeness',
        'point_obligation_coverage',
        'obligation_evidence_coverage',
        'tuple_coverage',
        'risk_coverage_weighted',
        'risk_closure_weighted',
        'critical_obligation_evidence_coverage',
      ]) {
        metrics[key] = 0.0;
      }
    }
    return metrics;
  }

  const coverage = _coverage_metrics(ledger);
  const byRisk = pyOr(coverage['by_risk_tier'], {});
  const criticalRaw = isDict(byRisk) ? byRisk['CRITICAL'] : null;
  const critical = isDict(criticalRaw) ? criticalRaw : {};
  const obligations = (ledger['obligations'] || []).filter(isDict) as Obj[];
  const reviewer = obligations.filter((row: Obj) =>
    ['reviewer', 'review'].includes(pyStr(pyOr(row['origin'], '')).toLowerCase()),
  );
  const [approvedByObligation] = _approved_waivers(artifacts);
  Object.assign(metrics, {
    obligation_total: coverage['obligation_total'] ?? 0,
    obligation_disposition_completeness: coverage['obligation_disposition_completeness'] ?? 1.0,
    point_obligation_coverage: coverage['point_obligation_coverage'] ?? 1.0,
    obligation_evidence_coverage: coverage['obligation_evidence_coverage'] ?? 1.0,
    tuple_coverage: coverage['tuple_coverage'] ?? 1.0,
    obligation_coverage_by_family: pyOr(coverage['by_family'], {}),
    obligation_coverage_by_risk_tier: byRisk,
    risk_coverage_weighted: coverage['risk_coverage_weighted'] ?? 1.0,
    risk_closure_weighted: _risk_closure_weighted(obligations, approvedByObligation),
    critical_obligation_evidence_coverage: critical['obligation_evidence_coverage'] ?? 1.0,
    stale_obligations: coverage['stale'] ?? 0,
    reviewer_obligations_added: reviewer.length,
    reviewer_obligations_unaddressed: reviewer.filter((row: Obj) =>
      !['covered', 'not_applicable', 'waived'].includes(row['status']),
    ).length,
  });
  Object.assign(metrics, _waiver_metrics(ledger, artifacts));
  return metrics;
}

export function compute_design_metrics(artifacts: Obj, traceability: Obj): Obj {
  const requirements = _rows(artifacts, 'requirement_ir', 'requirements');
  const rules = _rows(artifacts, 'business_rule_ir', 'rules');
  const points = _rows(artifacts, 'test_point_ir', 'test_points');
  const cases = _rows(artifacts, 'test_case_ir', 'test_cases');

  const requirementIds = new Set(requirements.filter((row) => pyTruthy(row['id'])).map((row) => row['id']));
  const ruleIds = new Set(rules.filter((row) => pyTruthy(row['id'])).map((row) => row['id']));
  const pointIds = new Set(points.filter((row) => pyTruthy(row['id'])).map((row) => row['id']));

  const coveredRuleIds = new Set<any>();
  for (const point of points) {
    for (const ruleId of point['rule_ids'] || []) {
      if (ruleIds.has(ruleId)) coveredRuleIds.add(ruleId);
    }
  }

  const coveredPointIds = new Set<any>();
  for (const testCase of cases) {
    for (const pointId of testCase['test_point_ids'] || []) {
      if (pointIds.has(pointId)) coveredPointIds.add(pointId);
    }
  }

  const coverage = isDict(traceability) ? pyOr(traceability['coverage'], {}) : {};
  const reqCoverage = isDict(coverage) ? pyOr(coverage['requirements'], {}) : {};
  const pointCoverage = isDict(coverage) ? pyOr(coverage['test_points'], {}) : {};
  const requirementTotal = isDict(reqCoverage) ? (reqCoverage['total'] ?? requirementIds.size) : requirementIds.size;
  const requirementCovered = isDict(reqCoverage) ? (reqCoverage['covered'] ?? 0) : 0;
  const pointTotal = isDict(pointCoverage) ? (pointCoverage['total'] ?? pointIds.size) : pointIds.size;
  const pointCovered = isDict(pointCoverage) ? (pointCoverage['covered'] ?? 0) : 0;

  const acceptanceCovered = requirements.filter((requirement) => pyTruthy(requirement['acceptance_criteria'])).length;
  const duplicateCount = cases.length - new Set(
    cases.filter((testCase) => pyTruthy(testCase['case_id'])).map((testCase) => testCase['case_id']),
  ).size;
  const unsupportedAssumptions = requirements.filter((requirement) =>
    requirement['status'] === 'active' &&
    ['ai_inference', 'pending_assumption'].includes(requirement['trust_level']),
  ).length;

  const nodes = isDict(traceability) ? pyOr(traceability['nodes'], []) : [];
  const orphans = isDict(traceability) ? pyOr(traceability['orphans'], {}) : {};
  let orphanCount = 0;
  if (isDict(orphans)) {
    for (const value of Object.values(orphans)) {
      if (Array.isArray(value)) orphanCount += value.length;
    }
  }
  const totalNodes = Array.isArray(nodes) && nodes.length > 0
    ? nodes.length
    : requirementIds.size + ruleIds.size + pointIds.size + cases.length;
  const traceabilityCompleteness = totalNodes > 0
    ? pyRound(1 - orphanCount / totalNodes, 4)
    : 1.0;

  const result: Obj = {
    requirement_coverage: _ratio(requirementCovered, requirementTotal),
    test_point_coverage: _ratio(pointCovered, pointTotal),
    business_rule_coverage: _ratio(coveredRuleIds.size, ruleIds.size),
    acceptance_criteria_coverage: _ratio(acceptanceCovered, requirements.length),
    duplicate_rate: _ratio(duplicateCount, cases.length),
    near_duplicate_warnings: near_duplicate_warnings(cases),
    unsupported_assumption_rate: _ratio(unsupportedAssumptions, requirements.length),
    traceability_completeness: traceabilityCompleteness,
    counts: {
      requirements: requirements.length,
      business_rules: rules.length,
      test_points: points.length,
      test_cases: cases.length,
    },
  };
  Object.assign(result, _obligation_metrics(artifacts, cases));
  // Object.assign 只复制可枚举值，需在合并后的对象上重新打浮点标记。
  for (const key of [
    'requirement_coverage',
    'test_point_coverage',
    'business_rule_coverage',
    'acceptance_criteria_coverage',
    'duplicate_rate',
    'unsupported_assumption_rate',
    'traceability_completeness',
    'obligation_disposition_completeness',
    'point_obligation_coverage',
    'obligation_evidence_coverage',
    'tuple_coverage',
    'risk_coverage_weighted',
    'risk_closure_weighted',
    'critical_obligation_evidence_coverage',
    'case_quality_machine_checks_pass_rate',
  ]) {
    markFloatField(result, key);
  }
  return result;
}

export function compute_change_metrics(changeSet: Obj, impact: Obj): Obj {
  const changes = isDict(changeSet) && Array.isArray(changeSet['changes']) ? changeSet['changes'] : [];
  const affected = isDict(impact) && Array.isArray(impact['affected_assets']) ? impact['affected_assets'] : [];

  const actionCounts: Record<string, number> = {};
  for (const item of changes) {
    if (!isDict(item)) continue;
    const action = item['action'] ?? 'UNKNOWN';
    actionCounts[action] = (actionCounts[action] ?? 0) + 1;
  }
  const impactLevelCounts: Record<string, number> = {};
  for (const item of affected) {
    if (!isDict(item)) continue;
    const level = item['impact_level'] ?? 'UNKNOWN';
    impactLevelCounts[level] = (impactLevelCounts[level] ?? 0) + 1;
  }

  return {
    action_counts: actionCounts,
    impact_level_counts: impactLevelCounts,
    affected_assets: affected.length,
    changes: changes.length,
  };
}
