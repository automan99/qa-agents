/** 质量门禁检查 G1–G5（M0 范围 + 覆盖义务治理）。 */
import { isDict, pyRepr, pyStr, ValueError } from './common.js';
import {
  OBLIGATION_STATUSES,
  REVIEW_INPUT_EXCLUDED_TYPES,
  _source_artifact_hashes as sourceArtifactHashes,
  coverage_metrics,
  load_coverage_context,
  verify_evidence,
} from './coverage.js';
import { LEDGER_KEY_ENV, verifyContentHash } from './lifecycle.js';
import { VALIDATORS } from './rules.js';
import { build_traceability } from './traceability.js';
import { verify_waiver } from './waiver.js';

type Obj = Record<string, any>;

function _rows(artifacts: Obj, artifactType: string, field: string): Obj[] {
  const artifact = artifacts[artifactType];
  if (!isDict(artifact)) return [];
  const rows = artifact[field];
  if (!Array.isArray(rows)) return [];
  return rows.filter(isDict);
}

const _HIGH_RISK = new Set(['HIGH', 'CRITICAL']);
const _TERMINAL_STATUSES = new Set(['covered', 'not_applicable', 'waived']);
const _G3_HIGH_RISK_ALLOWED = new Set([
  'point_covered',
  'covered',
  'pending',
  'not_applicable_proposed',
  'not_applicable',
  'waived',
]);
const _ISO_FIELDS = [
  'case_id',
  'objective',
  'preconditions',
  'test_data',
  'steps',
  'expected_results',
  'postconditions',
  'environment',
  'pass_fail_criteria',
  'priority',
  'requirement_ids',
  'source_refs',
];
const _NINE_CRITERIA = [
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

function _nonEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

function _truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

function _orUnknown(value: unknown): string {
  return _truthy(value) ? pyStr(value) : '<unknown>';
}

const _RECOGNIZED_COVERAGE_PROFILES = new Set(['legacy', 'obligation-v1']);

function _coverageProfile(artifacts: Obj): string | null {
  const value = artifacts['coverage_profile'];
  if (typeof value === 'string') return value;
  if (isDict(value)) {
    const profile = _truthy(value['coverage_profile'])
      ? value['coverage_profile']
      : value['profile'];
    if (typeof profile === 'string') return profile;
  }
  for (const key of ['run', 'run_manifest', 'run_json', 'run_metadata']) {
    const row = artifacts[key];
    if (isDict(row) && typeof row['coverage_profile'] === 'string') {
      return row['coverage_profile'];
    }
  }
  return null;
}

/** ``obligation-v1``（或未知非 legacy profile）必须执行 v2 检查。 */
function _explicitObligationProfile(artifacts: Obj): boolean {
  const profile = _coverageProfile(artifacts);
  return profile !== null && profile !== 'legacy';
}

/** 是否执行 v2 覆盖义务检查（fail closed）。 */
function _coverageActive(artifacts: Obj): boolean {
  const profile = _coverageProfile(artifacts);
  if (profile === 'legacy') return false;
  if (profile === 'obligation-v1') return true;
  if (profile !== null && !_RECOGNIZED_COVERAGE_PROFILES.has(profile)) {
    // 未知 profile 不按 legacy 放过；无论有无台账都按 v2 检查。
    return true;
  }
  const ledger = artifacts['coverage_obligation_ir'];
  if (!isDict(ledger)) return false;
  const testCaseIr = artifacts['test_case_ir'];
  if (isDict(testCaseIr)) {
    const version = testCaseIr['schema_version'];
    if (version !== null && version !== undefined) {
      return pyStr(version) === '2.0';
    }
  }
  return true;
}

function _missingLedgerBlocker(artifacts: Obj): string {
  const profile = _truthy(_coverageProfile(artifacts))
    ? _coverageProfile(artifacts)
    : 'unknown';
  return (
    '缺少覆盖义务台账 coverage-obligation-ir.json' +
    `（coverage_profile=${profile}）；请先运行 derive-obligations`
  );
}

function _explicitV2(artifacts: Obj): boolean {
  const testCaseIr = artifacts['test_case_ir'];
  return (
    isDict(testCaseIr) && pyStr(testCaseIr['schema_version']) === '2.0'
  );
}

function _obligationId(obligation: Obj): string {
  return _orUnknown(obligation['obligation_id']);
}

function _statusCounts(obligations: Obj[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of OBLIGATION_STATUSES) counts[status] = 0;
  for (const obligation of obligations) {
    const status = obligation['status'];
    if (typeof status === 'string' && status in counts) {
      counts[status] += 1;
    }
  }
  return counts;
}

function _caseEvidenceIndex(artifacts: Obj): Record<string, Obj[]> {
  const index: Record<string, Obj[]> = {};
  for (const testCase of _rows(artifacts, 'test_case_ir', 'test_cases')) {
    const evidence = testCase['coverage_evidence'];
    if (!Array.isArray(evidence)) continue;
    for (const entry of evidence) {
      if (!isDict(entry)) continue;
      const obligationId = entry['obligation_id'];
      if (typeof obligationId === 'string' && obligationId) {
        if (!index[obligationId]) index[obligationId] = [];
        index[obligationId].push(entry);
      }
    }
  }
  return index;
}

function _dispositions(artifacts: Obj): Record<string, Obj> {
  const result: Record<string, Obj> = {};
  for (const row of _rows(artifacts, 'coverage_disposition_ir', 'dispositions')) {
    if (row['obligation_id']) {
      result[String(row['obligation_id'])] = row;
    }
  }
  return result;
}

function _dispositionConfirmed(disposition: unknown): boolean {
  if (!isDict(disposition)) return false;
  for (const key of ['reviewer_confirmed', 'confirmed', 'approved']) {
    if (disposition[key] === true) return true;
  }
  for (const key of ['review_status', 'reviewer_status', 'status']) {
    const value = disposition[key];
    if (
      typeof value === 'string' &&
      ['confirmed', 'approved', 'accepted', 'complete', 'done'].includes(
        value.trim().toLowerCase(),
      )
    ) {
      return true;
    }
  }
  for (const key of ['confirmed_by', 'reviewed_by', 'reviewer']) {
    const value = disposition[key];
    if (typeof value === 'string' && value.trim()) return true;
  }
  return false;
}

function _waiverRows(artifacts: Obj): Obj[] {
  const rows: Obj[] = [];
  for (const key of ['coverage_waiver', 'coverage_waiver_ir', 'waiver', 'waivers']) {
    const value = artifacts[key];
    if (isDict(value)) {
      const nested = value['waivers'];
      if (Array.isArray(nested)) {
        rows.push(...nested.filter(isDict));
      } else if (value['obligation_id']) {
        rows.push(value);
      }
    } else if (Array.isArray(value)) {
      rows.push(...value.filter(isDict));
    }
  }
  return rows;
}

function _reviewRows(artifacts: Obj): Obj[] {
  const rows: Obj[] = [];
  for (const key of ['review_obligations', 'review_obligation_ir']) {
    rows.push(..._rows(artifacts, key, 'obligations'));
  }
  return rows;
}

function _pointEvidenceIndex(artifacts: Obj): Record<string, Obj[]> {
  const index: Record<string, Obj[]> = {};
  for (const point of _rows(artifacts, 'test_point_ir', 'test_points')) {
    const evidence = point['coverage_evidence'];
    if (!Array.isArray(evidence)) continue;
    for (const entry of evidence) {
      if (!isDict(entry)) continue;
      const obligationId = entry['obligation_id'];
      if (typeof obligationId === 'string' && obligationId) {
        if (!index[obligationId]) index[obligationId] = [];
        index[obligationId].push(entry);
      }
    }
  }
  return index;
}

function _sealedLedgerBlockers(ledger: Obj): string[] {
  return verifyContentHash(ledger).map(
    (error) => `台账封存校验失败：${error}`,
  );
}

function _validReleaseSignoff(value: unknown): boolean {
  if (typeof value === 'string') return Boolean(value.trim());
  if (isDict(value)) {
    const approvedBy = value['approved_by'];
    return typeof approvedBy === 'string' && Boolean(approvedBy.trim());
  }
  return false;
}

/** G4 必须消费净化清单，且清单不得泄漏设计侧产物。 */
function _reviewManifestBlockers(artifacts: Obj): string[] {
  const manifest = artifacts['review_input_manifest'];
  if (!isDict(manifest)) {
    return ['缺少评审输入净化清单 review-input-manifest.json'];
  }
  const blockers: string[] = verifyContentHash(manifest).map(
    (error) => `评审输入清单封存校验失败：${error}`,
  );
  const excludedTypes = new Set(REVIEW_INPUT_EXCLUDED_TYPES);
  const allowed = manifest['allowed'];
  if (Array.isArray(allowed)) {
    const leaked = allowed
      .filter((item) => excludedTypes.has(item))
      .map((item) => String(item))
      .sort();
    if (leaked.length > 0) {
      blockers.push(`评审输入清单允许列表包含禁止产物：${pyRepr(leaked)}`);
    }
  }
  const files = manifest['files'];
  if (!Array.isArray(files) || files.length === 0) {
    blockers.push('评审输入清单缺少 files');
    return blockers;
  }
  for (const entry of files) {
    if (!isDict(entry)) {
      blockers.push('评审输入清单文件项不是对象');
      continue;
    }
    const artifactType = entry['artifact_type'];
    if (typeof artifactType !== 'string' || !artifactType.trim()) {
      blockers.push('评审输入清单文件项缺少 artifact_type');
      continue;
    }
    if (excludedTypes.has(artifactType)) {
      blockers.push(`评审输入清单包含禁止产物 ${artifactType}`);
    }
    if (!entry['path'] || !entry['sha256']) {
      blockers.push('评审输入清单文件项缺少 path 或 sha256');
    }
  }
  return blockers;
}

/** G4 必须消费评审员独立义务结果，并记录合并审计。 */
function _reviewObligationsBlockers(artifacts: Obj): string[] {
  const artifact = artifacts['review_obligations'];
  if (!isDict(artifact)) {
    return ['缺少评审员独立义务产物 review-obligations.json'];
  }
  const blockers: string[] = [];
  if (!Array.isArray(artifact['obligations'])) {
    blockers.push('review-obligations.json 缺少 obligations 列表');
  }
  const merged =
    _truthy(artifact['merged_at']) ||
    artifact['merge_audit'] === 'review_obligations_merged';
  if (!merged) {
    blockers.push('评审员义务未记录合并审计事件 review_obligations_merged');
  }
  return blockers;
}

const _V2_RULE_VALIDATIONS = [
  // QA-CASE-101..112（机器可检查项）
  'iso29119_fields_present',
  'objective_traceable',
  'precision_no_vague_terms',
  'expected_results_verifiable',
  'test_data_specific',
  'preconditions_sufficient',
  'environment_present',
  'postconditions_present',
  'pass_fail_criteria_present',
  'case_intent_unique',
  'nine_criteria_self_check',
  // QA-TRACE-103
  'coverage_evidence_source_refs',
  // QA-COV-112 / QA-COV-116
  'no_duplicate_obligation_disposition',
  'coverage_targets_declared',
  // QA-GOV-003 与豁免治理
  'schema_version_profile',
  'waiver_requires_residual_owner',
  'waiver_requires_compensating_verification',
  'critical_waiver_two_approvers',
  'waiver_not_expired',
  'waiver_digest_matches',
  'waiver_separation_of_duties',
];

function _v2RuleBlockers(artifacts: Obj): string[] {
  const errors: string[] = [];
  for (const validation of _V2_RULE_VALIDATIONS) {
    const validator = VALIDATORS[validation];
    if (typeof validator !== 'function') {
      errors.push(`G4：未知规则校验器 ${pyRepr(validation)}`);
      continue;
    }
    errors.push(...validator({ id: validation }, artifacts));
  }
  return errors;
}

function _verifiedWaivers(
  artifacts: Obj,
  ledger: Obj,
  blockers: string[],
): [Obj[], Record<string, Obj>] {
  const key = process.env[LEDGER_KEY_ENV] ?? null;
  const valid: Obj[] = [];
  const byObligation: Record<string, Obj> = {};
  const rows = _waiverRows(artifacts);
  rows.forEach((row, index) => {
    const label = _truthy(row['waiver_id'])
      ? pyStr(row['waiver_id'])
      : _truthy(row['obligation_id'])
        ? pyStr(row['obligation_id'])
        : `<waiver-${index}>`;
    const errors = verify_waiver(row, ledger, { key });
    if (errors.length > 0) {
      for (const error of errors) {
        blockers.push(`${label}：豁免校验失败：${error}`);
      }
      return;
    }
    valid.push(row);
    const obligationId = _truthy(row['obligation_id'])
      ? pyStr(row['obligation_id'])
      : '';
    if (obligationId) byObligation[obligationId] = row;
  });
  return [valid, byObligation];
}

function _sourceHashes(
  artifacts: Obj,
  recorded: Obj,
): Record<string, string> | null {
  const selected: Obj = {};
  for (const [key, value] of Object.entries(artifacts)) {
    if (key in recorded) selected[key] = value;
  }
  const hashes = sourceArtifactHashes(selected);
  return Object.keys(hashes).length > 0 ? hashes : null;
}

function _pointTarget(strategy: unknown): number | null {
  if (!isDict(strategy)) return null;
  const targets = strategy['coverage_targets'];
  if (!isDict(targets)) return null;
  const candidates: unknown[] = [
    targets['point_obligation_coverage_min'],
    targets['g3_point_obligation_coverage_min'],
  ];
  const g3 = targets['g3'];
  if (isDict(g3)) {
    candidates.push(g3['point_obligation_coverage_min']);
  }
  for (const candidate of candidates) {
    if (typeof candidate === 'number') return candidate;
  }
  return null;
}

function _v2CaseBlockers(artifacts: Obj, knownIds: Set<string>): string[] {
  const blockers: string[] = [];
  for (const testCase of _rows(artifacts, 'test_case_ir', 'test_cases')) {
    const caseId = _orUnknown(testCase['case_id']);
    for (const field of _ISO_FIELDS) {
      if (!_nonEmpty(testCase[field])) {
        blockers.push(`${caseId}：v2 用例缺少 ISO 字段 ${field}`);
      }
    }
    const rawSelfCheck = isDict(testCase['quality_self_check'])
      ? testCase['quality_self_check']
      : {};
    for (const criterion of _NINE_CRITERIA) {
      const value = rawSelfCheck[criterion];
      const status = isDict(value) ? value['status'] : value;
      if (status !== 'pass') {
        blockers.push(`${caseId}：九项自检未通过 ${criterion}`);
      }
    }
    const obligationIds = (
      Array.isArray(testCase['coverage_obligation_ids'])
        ? testCase['coverage_obligation_ids']
        : []
    ).filter(
      (item: unknown): item is string => typeof item === 'string' && Boolean(item),
    );
    if (obligationIds.length === 0) {
      blockers.push(`${caseId}：缺少 coverage_obligation_ids`);
    }
    const evidenceIds = new Set<string>();
    for (const entry of Array.isArray(testCase['coverage_evidence'])
      ? testCase['coverage_evidence']
      : []) {
      if (!isDict(entry)) continue;
      const evidenceId = _truthy(entry['obligation_id'])
        ? pyStr(entry['obligation_id'])
        : '';
      if (evidenceId) evidenceIds.add(evidenceId);
      if (evidenceId && !obligationIds.includes(evidenceId)) {
        blockers.push(
          `${caseId}：coverage_evidence 义务 ${evidenceId} ` +
            '未在 coverage_obligation_ids 中声明',
        );
      }
    }
    for (const obligationId of obligationIds) {
      if (!knownIds.has(obligationId)) {
        blockers.push(`${caseId}：引用未知义务 ${obligationId}`);
      } else if (!evidenceIds.has(obligationId)) {
        blockers.push(`${caseId}：义务 ${obligationId} 缺少 coverage_evidence`);
      }
    }
  }
  return blockers;
}

function _hasPendingInfo(artifacts: Obj, requirement: Obj): boolean {
  for (const key of ['pending_info', 'pending_items', 'pending_questions']) {
    if (_nonEmpty(requirement[key])) return true;
  }
  const requirementId = _truthy(requirement['id'])
    ? pyStr(requirement['id'])
    : '';
  if (!requirementId) return false;
  for (const obligation of _rows(
    artifacts,
    'coverage_obligation_ir',
    'obligations',
  )) {
    if (obligation['status'] !== 'pending') continue;
    const rawTarget = isDict(obligation['target']) ? obligation['target'] : {};
    const targetIds = new Set<string>([
      _truthy(rawTarget['id']) ? pyStr(rawTarget['id']) : '',
    ]);
    for (const item of Array.isArray(rawTarget['requirement_ids'])
      ? rawTarget['requirement_ids']
      : []) {
      if (typeof item === 'string') targetIds.add(item);
    }
    if (targetIds.has(requirementId)) return true;
    const question = _truthy(obligation['question'])
      ? pyStr(obligation['question'])
      : '';
    if (requirementId && question.includes(requirementId)) return true;
  }
  return false;
}

const _STRUCTURED_FACT_KEYS = [
  'boundaries',
  'roles',
  'states',
  'data_constraints',
  'interfaces',
];

function _checkG1(artifacts: Obj): [string[], string[]] {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const requirementArtifact = artifacts['requirement_ir'];
  if (!isDict(requirementArtifact) || !_truthy(requirementArtifact['requirements'])) {
    blockers.push('需求 IR 缺失或为空');
    return [blockers, warnings];
  }

  const requirements = _rows(artifacts, 'requirement_ir', 'requirements');
  for (const requirement of requirements) {
    const requirementId =
      'id' in requirement ? requirement['id'] : '<unknown>';
    if (!_truthy(requirement['source_refs'])) {
      blockers.push(`${requirementId}：缺少 source_refs`);
    }
    if (
      requirement['trust_level'] === 'ai_inference' &&
      requirement['status'] === 'active'
    ) {
      blockers.push(
        `${requirementId}：AI 推断不能作为已确认的活跃事实`,
      );
    }
    for (const ambiguity of Array.isArray(requirement['ambiguities'])
      ? requirement['ambiguities']
      : []) {
      if (!isDict(ambiguity)) continue;
      const ambiguityStatus =
        'status' in ambiguity ? ambiguity['status'] : 'open';
      const priority = _truthy(requirement['priority'])
        ? pyStr(requirement['priority'])
        : '';
      const blocksMedium = ['P0', 'P1'].includes(priority);
      const severity = pyStr(ambiguity['severity']);
      if (
        ambiguityStatus === 'open' &&
        (severity === 'high' || (blocksMedium && severity === 'medium'))
      ) {
        const ambiguityId =
          'id' in ambiguity ? ambiguity['id'] : '<unknown>';
        blockers.push(
          `${requirementId}：存在未解决的${severity === 'high' ? '高' : '中'}严重级歧义 ${ambiguityId}`,
        );
      }
    }
  }

  // v2：P0/P1 必须有结构化事实，否则需要显式 pending_info。
  if (_explicitObligationProfile(artifacts)) {
    for (const requirement of requirements) {
      if (!['P0', 'P1'].includes(requirement['priority'])) continue;
      if (requirement['status'] !== 'active') continue;
      if (
        _STRUCTURED_FACT_KEYS.some((key) => _nonEmpty(requirement[key]))
      ) {
        continue;
      }
      if (_hasPendingInfo(artifacts, requirement)) continue;
      const requirementId =
        'id' in requirement ? requirement['id'] : '<unknown>';
      blockers.push(
        `${requirementId}：P0/P1 需求缺少` +
          '边界/角色/状态/数据约束/接口事实，且没有 pending_info 义务',
      );
    }
  }

  for (const conflict of _rows(artifacts, 'conflict_ir', 'conflicts')) {
    const status = 'status' in conflict ? conflict['status'] : 'open';
    if (status === 'open') {
      const conflictId = 'id' in conflict ? conflict['id'] : '<unknown>';
      blockers.push(`${conflictId}：存在未解决的文档冲突`);
    }
  }

  const quality = artifacts['requirement_quality_report'];
  if (isDict(quality)) {
    for (const item of Array.isArray(quality['blocking_items'])
      ? quality['blocking_items']
      : []) {
      blockers.push(`需求质量：${item}`);
    }
  }

  return [blockers, warnings];
}

const _COVERAGE_REVIEW_TOLERANCE = 1e-3;
const _L2_METRIC_KEYS = [
  'obligation_disposition_completeness',
  'point_obligation_coverage',
  'obligation_evidence_coverage',
];

/** 返回 [0, 1] 内的有限数值，否则 null。 */
function _ratioInRange(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return value;
}

function _ratioFieldBlockers(
  label: string,
  entry: unknown,
  allowNotComputed: boolean,
): string[] {
  if (!isDict(entry)) {
    return [`${label} 必须是对象`];
  }
  if (_ratioInRange(entry['value']) !== null) return [];
  if (
    allowNotComputed &&
    entry['value'] === null &&
    entry['status'] === 'not_computed'
  ) {
    const reason = entry['reason'];
    if (typeof reason === 'string' && reason.trim().length > 0) return [];
    return [`${label} 标记 not_computed 时缺少 reason`];
  }
  return [`${label} 的 value 必须是 [0, 1] 内的数值`];
}

function _metricValue(entry: unknown): unknown {
  return isDict(entry) ? entry['value'] : undefined;
}

/**
 * G4：校验评审报告 coverage_review 结构，并与工具产物
 * coverage-metrics.json 的 metrics 交叉核对，防止评审员自报覆盖数字。
 * 仅在覆盖检查激活时调用。
 */
function _coverageReviewBlockers(artifacts: Obj): string[] {
  const blockers: string[] = [];
  const review = artifacts['review_report'];
  const coverageReview = isDict(review)
    ? review['coverage_review']
    : undefined;
  if (!isDict(coverageReview)) {
    return ['G4 评审报告缺少 coverage_review 段'];
  }

  const levels = coverageReview['levels'];
  if (!isDict(levels)) {
    blockers.push('coverage_review.levels 缺失或不是对象');
  } else {
    for (const level of ['L1', 'L2', 'L3', 'L4']) {
      if (!(level in levels)) {
        blockers.push(`coverage_review.levels 缺少 ${level}`);
        continue;
      }
      blockers.push(
        ..._ratioFieldBlockers(
          `coverage_review.levels.${level}`,
          levels[level],
          level === 'L3' || level === 'L4',
        ),
      );
    }
  }

  const l2Metrics = coverageReview['l2_metrics'];
  if (!isDict(l2Metrics)) {
    blockers.push('coverage_review.l2_metrics 缺失或不是对象');
  } else {
    for (const key of _L2_METRIC_KEYS) {
      if (!(key in l2Metrics)) {
        blockers.push(`coverage_review.l2_metrics 缺少 ${key}`);
        continue;
      }
      blockers.push(
        ..._ratioFieldBlockers(
          `coverage_review.l2_metrics.${key}`,
          l2Metrics[key],
          false,
        ),
      );
    }
  }

  const artifact = artifacts['coverage_metrics'];
  if (!isDict(artifact)) {
    blockers.push(
      '缺少覆盖指标产物 coverage-metrics.json（coverage_metrics）',
    );
    return blockers;
  }
  for (const error of verifyContentHash(artifact)) {
    blockers.push(`覆盖指标产物封存校验失败：${error}`);
  }
  // 若台账已被重新封存（例如合并了第一遍评审员义务）而指标产物未重跑，
  // ledger_content_hash 会对不上，此时评审报告的覆盖数字已过时。
  const currentLedger = artifacts['coverage_obligation_ir'];
  if (isDict(currentLedger)) {
    if (artifact['ledger_content_hash'] !== currentLedger['content_hash']) {
      blockers.push(
        'coverage-metrics.json 与当前台账不一致' +
          '（ledger_content_hash 不匹配），请重跑 check-coverage',
      );
    }
  }
  const metrics = artifact['metrics'];
  if (!isDict(metrics)) {
    blockers.push('覆盖指标产物缺少 metrics');
    return blockers;
  }

  // 只对齐评审报告与工具产物都负责的指标；L3（产品风险覆盖）来自 Risk IR，
  // 不由本产物计算，因此不做交叉核对。
  const crossChecks: Array<[string, unknown, unknown]> = [];
  if (isDict(levels)) {
    crossChecks.push([
      'coverage_review.levels.L1.value',
      _metricValue(levels['L1']),
      metrics['requirement_coverage'],
    ]);
    crossChecks.push([
      'coverage_review.levels.L2.value',
      _metricValue(levels['L2']),
      metrics['obligation_evidence_coverage'],
    ]);
    const l4 = _metricValue(levels['L4']);
    if (typeof l4 === 'number' && Number.isFinite(l4)) {
      crossChecks.push([
        'coverage_review.levels.L4.value',
        l4,
        metrics['tuple_coverage'],
      ]);
    }
  }
  if (isDict(l2Metrics)) {
    for (const key of _L2_METRIC_KEYS) {
      crossChecks.push([
        `coverage_review.l2_metrics.${key}.value`,
        _metricValue(l2Metrics[key]),
        metrics[key],
      ]);
    }
  }

  for (const [label, reported, authoritative] of crossChecks) {
    // 结构非法已在前面计入阻塞，这里不重复报。
    if (_ratioInRange(reported) === null) continue;
    if (
      typeof authoritative !== 'number' ||
      !Number.isFinite(authoritative)
    ) {
      blockers.push(`${label} 与覆盖指标产物不一致：产物缺少数值指标`);
      continue;
    }
    if (
      Math.abs((reported as number) - authoritative) >
      _COVERAGE_REVIEW_TOLERANCE
    ) {
      blockers.push(
        `${label} 与覆盖指标产物不一致` +
          `（评审 ${pyStr(reported)}，产物 ${pyStr(authoritative)}）`,
      );
    }
  }

  return blockers;
}

function _checkG4(artifacts: Obj): [string[], string[]] {
  const blockers: string[] = [];
  const warnings: string[] = [];

  // 族级完整性诊断：适用谓词为 true 却生成 0 条义务，说明来源 IR 形状缺失。
  const coverageLedger = artifacts['coverage_obligation_ir'];
  if (isDict(coverageLedger) && Array.isArray(coverageLedger['diagnostics'])) {
    for (const diagnostic of coverageLedger['diagnostics']) {
      if (!isDict(diagnostic)) continue;
      const message = _truthy(diagnostic['message'])
        ? pyStr(diagnostic['message'])
        : '覆盖义务族级诊断失败';
      if (diagnostic['severity'] === 'blocker') {
        blockers.push(`覆盖诊断：${message}`);
      } else {
        warnings.push(`覆盖诊断：${message}`);
      }
    }
  }

  const cases = _rows(artifacts, 'test_case_ir', 'test_cases');
  const points = _rows(artifacts, 'test_point_ir', 'test_points');
  const pointIds = new Set(points.filter((p) => p['id']).map((p) => p['id']));
  const seenCases = new Set<unknown>();

  if (cases.length === 0) {
    blockers.push('测试用例 IR 缺失或为空');
  }

  for (const testCase of cases) {
    const caseId = testCase['case_id'];
    if (!caseId) {
      blockers.push('存在缺少 case_id 的测试用例');
      continue;
    }
    if (seenCases.has(caseId)) {
      blockers.push(`${caseId}：case_id 重复`);
    }
    seenCases.add(caseId);
    if (!_truthy(testCase['expected_results'])) {
      blockers.push(`${caseId}：缺少 expected_results`);
    }
    if (!_truthy(testCase['preconditions'])) {
      blockers.push(`${caseId}：preconditions 为空`);
    }
    if (!_truthy(testCase['test_data'])) {
      blockers.push(`${caseId}：test_data 为空`);
    }
    if (!_truthy(testCase['steps'])) {
      blockers.push(`${caseId}：steps 为空`);
    }
    if (!_truthy(testCase['source_refs'])) {
      blockers.push(`${caseId}：缺少 source_refs`);
    }
    if (!_truthy(testCase['test_point_ids'])) {
      blockers.push(`${caseId}：缺少 test_point_ids`);
    }
    for (const pointId of Array.isArray(testCase['test_point_ids'])
      ? testCase['test_point_ids']
      : []) {
      if (!pointIds.has(pointId)) {
        blockers.push(`${caseId}：未知测试点 ${pointId}`);
      }
    }
  }

  const review = artifacts['review_report'];
  if (!isDict(review)) {
    blockers.push('缺少 G4 评审报告');
  } else {
    if (review['review_status'] !== 'complete') {
      blockers.push('评审报告未完成');
    }
    if (review['verdict'] !== 'pass') {
      blockers.push(`评审结论为 ${pyRepr(review['verdict'])}，不是 'pass'`);
    }
    if (_truthy(review['blockers'])) {
      blockers.push('评审报告包含阻塞项');
    }
    const score = review['score'];
    if (typeof score !== 'number' || score < 90) {
      blockers.push('评审分数低于 90');
    }
    for (const finding of Array.isArray(review['findings'])
      ? review['findings']
      : []) {
      if (isDict(finding) && finding['severity'] === 'critical') {
        const findingId =
          'finding_id' in finding ? finding['finding_id'] : '<unknown>';
        blockers.push(`严重评审发现：${findingId}`);
      }
    }
  }

  const traceability = build_traceability(artifacts);
  const requirements = _rows(artifacts, 'requirement_ir', 'requirements');
  const p0Ids = new Set(
    requirements
      .filter((req) => req['priority'] === 'P0' && req['id'])
      .map((req) => req['id']),
  );
  const uncovered = new Set(traceability['uncovered_requirements']);
  const p0Uncovered = [...p0Ids].filter((id) => uncovered.has(id)).sort();
  for (const requirementId of p0Uncovered) {
    blockers.push(`${requirementId}：P0 需求没有测试点`);
  }

  for (const caseId of traceability['orphans']['test_cases']) {
    warnings.push(`${caseId}：孤儿测试用例（已被阻塞）`);
  }

  if (_coverageActive(artifacts)) {
    const ledger = artifacts['coverage_obligation_ir'];
    if (!isDict(ledger)) {
      blockers.push(_missingLedgerBlocker(artifacts));
    } else {
      blockers.push(..._sealedLedgerBlockers(ledger));
    }
    blockers.push(..._reviewManifestBlockers(artifacts));
    blockers.push(..._reviewObligationsBlockers(artifacts));
    const obligations = _rows(
      artifacts,
      'coverage_obligation_ir',
      'obligations',
    );
    const knownIds = new Set(obligations.map(_obligationId));

    // 每条 covered 义务必须有通过 required_evidence 校验的用例证据。
    const evidenceIndex = _caseEvidenceIndex(artifacts);
    for (const obligation of obligations) {
      if (obligation['status'] !== 'covered') continue;
      const obligationId = _obligationId(obligation);
      const entries = evidenceIndex[obligationId] ?? [];
      if (
        entries.length === 0 ||
        !entries.some((entry) => verify_evidence(obligation, entry))
      ) {
        blockers.push(
          `${obligationId}：covered 义务缺少匹配的用例覆盖证据`,
        );
      }
    }

    let validWaivers: Obj[] = [];
    let validByObligation: Record<string, Obj> = {};
    if (isDict(ledger)) {
      [validWaivers, validByObligation] = _verifiedWaivers(
        artifacts,
        ledger,
        blockers,
      );
    }

    const recordedHashes = isDict(ledger)
      ? ledger['source_artifact_hashes']
      : null;
    const sourceHashes =
      isDict(recordedHashes) && Object.keys(recordedHashes).length > 0
        ? _sourceHashes(artifacts, recordedHashes)
        : null;
    const context = load_coverage_context(artifacts, {
      verified_waivers: validWaivers,
      source_hashes: sourceHashes,
    });
    const reconciled = context['obligations'] as Obj[];
    const byId = context['by_id'] as Record<string, Obj>;
    const dispositions = _dispositions(artifacts);

    // 已因覆盖状态（stale/uncovered/pending/N/A/waived 等）被阻塞的义务 ID。
    // 这些 ID 不再重复输出泛化的“评审员义务未处置”，避免同一 ID 跨类别计数。
    const statusBlocked = new Set<string>();
    for (const obligation of reconciled) {
      const obligationId = _obligationId(obligation);
      const risk = String(
        _truthy(obligation['risk_level']) ? obligation['risk_level'] : '',
      ).toUpperCase();
      const status = obligation['status'];
      if (status === 'stale') {
        blockers.push(
          `${obligationId}：义务为 stale，需重新派生或重新验证`,
        );
        statusBlocked.add(obligationId);
        continue;
      }
      if (status === 'uncovered') {
        blockers.push(`${obligationId}：义务仍未覆盖`);
        statusBlocked.add(obligationId);
        continue;
      }
      if (status === 'pending') {
        if (_HIGH_RISK.has(risk)) {
          blockers.push(`${obligationId}：${risk} 义务不得停留在 pending`);
          statusBlocked.add(obligationId);
        } else {
          warnings.push(
            `${obligationId}：${risk} 义务 pending，记录为残余风险`,
          );
        }
      } else if (status === 'point_covered') {
        blockers.push(
          `${obligationId}：${risk || 'UNKNOWN'} 义务只有点级覆盖，` +
            '缺少用例证据',
        );
        statusBlocked.add(obligationId);
      } else if (
        status === 'not_applicable' ||
        status === 'not_applicable_proposed'
      ) {
        const disposition = dispositions[obligationId];
        if (_HIGH_RISK.has(risk)) {
          if (!(obligationId in validByObligation)) {
            blockers.push(
              `${obligationId}：${risk} N/A 缺少经验证的人工豁免`,
            );
            statusBlocked.add(obligationId);
          }
        } else if (!_dispositionConfirmed(disposition)) {
          blockers.push(
            `${obligationId}：N/A 缺少评审员确认的处置理由`,
          );
          statusBlocked.add(obligationId);
        }
      } else if (status === 'waived') {
        if (!(obligationId in validByObligation)) {
          blockers.push(`${obligationId}：waived 义务缺少经验证的豁免`);
          statusBlocked.add(obligationId);
        }
      }
    }

    // 豁免只能升级已声明的 N/A/pending 处置，不能替代处置。
    for (const obligationId of Object.keys(validByObligation).sort()) {
      const obligation = byId[obligationId];
      if (obligation === undefined) continue;
      const risk = String(
        _truthy(obligation['risk_level']) ? obligation['risk_level'] : '',
      ).toUpperCase();
      if (!_HIGH_RISK.has(risk)) continue;
      if (
        !['pending', 'uncovered'].includes(obligation['status'])
      ) {
        continue;
      }
      blockers.push(
        `${obligationId}：${risk} 豁免缺少先前 N/A/pending 处置，` +
          '不能替代处置',
      );
    }

    // 评审员第一遍义务必须全部合并并有终态处置。
    // 评审产物行与台账 reviewer 义务按 obligation_id 取并集：同一未处置
    // 义务只产生一条阻塞，避免 G4 阻塞计数重复；台账中缺失的 ID 仍单独报告。
    // 若该 ID 已被更具体的覆盖状态阻塞（pending/uncovered/N/A 等），则不再
    // 追加泛化的“评审员义务未处置”，保证每个 ID 只计一次。
    const reviewerSeen = new Set<string>();
    for (const row of _reviewRows(artifacts)) {
      const obligationId = _orUnknown(row['obligation_id']);
      if (reviewerSeen.has(obligationId)) continue;
      reviewerSeen.add(obligationId);
      const obligation = byId[obligationId];
      if (obligation === undefined) {
        blockers.push(`${obligationId}：评审员义务未合并入台账`);
      } else if (
        !_TERMINAL_STATUSES.has(obligation['status']) &&
        !statusBlocked.has(obligationId)
      ) {
        blockers.push(
          `${obligationId}：评审员义务未处置` +
            `（status=${pyRepr(obligation['status'])}）`,
        );
      }
    }
    for (const obligation of reconciled) {
      if (
        obligation['origin'] !== 'reviewer' &&
        obligation['family'] !== 'reviewer'
      ) {
        continue;
      }
      const obligationId = _obligationId(obligation);
      if (reviewerSeen.has(obligationId)) continue;
      reviewerSeen.add(obligationId);
      if (
        !_TERMINAL_STATUSES.has(obligation['status']) &&
        !statusBlocked.has(obligationId)
      ) {
        blockers.push(
          `${obligationId}：评审员义务未处置` +
            `（status=${pyRepr(obligation['status'])}）`,
        );
      }
    }

    // 风险闭环：高风险风险必须关联已闭环义务。
    for (const riskRow of _rows(artifacts, 'risk_ir', 'risks')) {
      const riskId = _orUnknown(riskRow['id']);
      const obligationIds = (
        Array.isArray(riskRow['obligation_ids'])
          ? riskRow['obligation_ids']
          : []
      ).filter(
        (item: unknown): item is string =>
          typeof item === 'string' && Boolean(item),
      );
      if (obligationIds.length === 0) {
        blockers.push(`${riskId}：风险未关联覆盖义务`);
        continue;
      }
      const level = String(
        _truthy(riskRow['level']) ? riskRow['level'] : '',
      ).toUpperCase();
      if (!_HIGH_RISK.has(level)) continue;
      for (const obligationId of obligationIds) {
        const obligation = byId[obligationId];
        if (
          obligation === undefined ||
          !_TERMINAL_STATUSES.has(obligation['status'])
        ) {
          blockers.push(
            `${riskId}：${level} 风险义务 ${obligationId} 未闭环`,
          );
        }
      }
    }

    blockers.push(..._coverageReviewBlockers(artifacts));

    if (_explicitV2(artifacts)) {
      blockers.push(..._v2CaseBlockers(artifacts, knownIds));
      blockers.push(..._v2RuleBlockers(artifacts));
    }
  }

  return [blockers, warnings];
}

function _checkG5(artifacts: Obj): [string[], string[]] {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (_rows(artifacts, 'requirement_ir', 'requirements').length === 0) {
    blockers.push('需求 IR 缺失或为空');
  }
  if (_rows(artifacts, 'test_point_ir', 'test_points').length === 0) {
    blockers.push('测试点 IR 缺失或为空');
  }
  if (_rows(artifacts, 'test_case_ir', 'test_cases').length === 0) {
    blockers.push('测试用例 IR 缺失或为空');
  }

  const traceability = build_traceability(artifacts);
  for (const caseId of traceability['orphans']['test_cases']) {
    blockers.push(`${caseId}：孤儿测试用例`);
  }
  for (const pointId of traceability['orphans']['test_points']) {
    blockers.push(`${pointId}：孤儿测试点`);
  }

  const requirements = _rows(artifacts, 'requirement_ir', 'requirements');
  const p0Ids = new Set(
    requirements
      .filter((req) => req['priority'] === 'P0' && req['id'])
      .map((req) => req['id']),
  );
  const uncovered = new Set(traceability['uncovered_requirements']);
  for (const requirementId of [...p0Ids].filter((id) => uncovered.has(id)).sort()) {
    blockers.push(`${requirementId}：未覆盖的 P0 需求`);
  }

  const review = artifacts['review_report'];
  if (!isDict(review)) {
    blockers.push('缺少评审报告');
  } else {
    if (review['review_status'] !== 'complete') {
      blockers.push('评审报告未完成');
    }
    if (review['verdict'] !== 'pass') {
      blockers.push('评审结论不是 pass');
    }
    if (_truthy(review['blockers'])) {
      blockers.push('评审报告包含阻塞项');
    }
    const score = review['score'];
    if (typeof score !== 'number' || score < 90) {
      blockers.push('评审分数低于 90');
    }
  }

  if (_coverageActive(artifacts)) {
    const ledger = artifacts['coverage_obligation_ir'];
    if (!isDict(ledger)) {
      blockers.push(_missingLedgerBlocker(artifacts));
    } else {
      blockers.push(..._sealedLedgerBlockers(ledger));
    }
    const key = process.env[LEDGER_KEY_ENV] ?? null;
    const waiverRows = _waiverRows(artifacts);
    const waiverArtifact = artifacts['coverage_waiver'];
    const artifactSignoff = isDict(waiverArtifact)
      ? waiverArtifact['release_signoff']
      : null;

    if (waiverRows.length > 0 && !key) {
      blockers.push(
        `存在豁免但未设置 ${LEDGER_KEY_ENV}，发布进程必须提供密钥` +
          '以验证签名',
      );
    }

    const verifiedWaivers: Obj[] = [];
    waiverRows.forEach((row, index) => {
      const label = _truthy(row['waiver_id'])
        ? pyStr(row['waiver_id'])
        : _truthy(row['obligation_id'])
          ? pyStr(row['obligation_id'])
          : `<waiver-${index}>`;
      const errors = verify_waiver(row, ledger, { key });
      for (const error of errors) {
        blockers.push(`${label}：豁免校验失败：${error}`);
      }
      if (errors.length === 0) verifiedWaivers.push(row);
      if (
        String(_truthy(row['risk_level']) ? row['risk_level'] : '').toUpperCase() ===
        'CRITICAL'
      ) {
        const signoff = _truthy(row['release_signoff'])
          ? row['release_signoff']
          : artifactSignoff;
        if (!_validReleaseSignoff(signoff)) {
          blockers.push(
            `${label}：CRITICAL 豁免缺少发布签核 release_signoff`,
          );
        }
      }
    });

    // 发布门禁必须应用已验证 waiver 的调和视图，而不是原始状态。
    const context = load_coverage_context(artifacts, {
      verified_waivers: verifiedWaivers,
    });
    for (const obligation of context['obligations'] as Obj[]) {
      const obligationId = _obligationId(obligation);
      const status = obligation['status'];
      const risk = String(
        _truthy(obligation['risk_level']) ? obligation['risk_level'] : '',
      ).toUpperCase();
      if (status === 'uncovered' || status === 'stale') {
        blockers.push(
          `${obligationId}：发布前义务状态为 ${status}`,
        );
      } else if (status === 'point_covered') {
        blockers.push(
          `${obligationId}：发布前义务只有点级覆盖（point_covered）`,
        );
      } else if (status === 'pending' && _HIGH_RISK.has(risk)) {
        blockers.push(`${obligationId}：${risk} 义务仍为 pending`);
      }
    }

    const summary = isDict(ledger) ? ledger['summary'] : null;
    if (!isDict(summary) || Object.keys(summary).length === 0) {
      blockers.push('台账缺少 summary');
    }
  }

  return [blockers, warnings];
}

function _checkG2(artifacts: Obj): [string[], string[]] {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const strategy = artifacts['strategy_ir'];
  if (!isDict(strategy)) {
    blockers.push('缺少策略 IR');
    return [blockers, warnings];
  }

  const scope = strategy['scope'];
  if (!isDict(scope) || !_truthy(scope['in_scope'])) {
    blockers.push('策略：in_scope 缺失或为空');
  }

  const objectives = strategy['objectives'];
  if (!Array.isArray(objectives) || objectives.length === 0) {
    blockers.push('策略：缺少 objectives');
  }

  if (
    !['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(
      strategy['risk_level'] as string,
    )
  ) {
    blockers.push('策略：risk_level 缺失或非法');
  }

  const methods = strategy['methods'];
  if (!Array.isArray(methods) || methods.length === 0) {
    blockers.push('策略：没有选择任何测试方法');
  } else {
    methods.forEach((method, index) => {
      if (!isDict(method)) {
        blockers.push(`策略：method[${index}] 不是对象`);
        return;
      }
      const name = _truthy(method['name'])
        ? method['name']
        : `method[${index}]`;
      if (!_truthy(method['name'])) {
        blockers.push(`策略：method[${index}] 缺少 name`);
      }
      if (!_truthy(method['rationale'])) {
        blockers.push(`策略：方法 ${name} 缺少 rationale`);
      }
      if (!_truthy(method['risks_covered'])) {
        warnings.push(`策略：方法 ${name} 没有覆盖任何列出的风险`);
      }
    });
  }

  const inapplicable = Array.isArray(strategy['inapplicable_methods'])
    ? strategy['inapplicable_methods']
    : [];
  inapplicable.forEach((method, index) => {
    if (!isDict(method) || !_truthy(method['reason'])) {
      blockers.push(`策略：不适用方法[${index}] 缺少 reason`);
    }
  });

  if (_explicitObligationProfile(artifacts)) {
    blockers.push(..._strategyCoverageBlockers(artifacts, strategy));
  }

  return [blockers, warnings];
}

// 方法名 → family 的确定性映射，用于 G2 的方法-维度覆盖检查。
// 策略里的 test_dimensions/coverage_targets 可能写成 `family/维度` 标签；
// 这里统一取 `/` 前的 family ID，避免词汇漂移把合法策略判失败。
function _familyId(label: string): string {
  const slash = label.indexOf('/');
  return (slash >= 0 ? label.slice(0, slash) : label).trim();
}

const _FAMILY_METHODS: Record<string, Set<string>> = {
  boundary: new Set(['boundary-value', 'out-of-range']),
  functional: new Set([
    'equivalence-partitioning',
    'invalid-value',
    'scenario',
    'business-process',
    'cause-effect',
  ]),
  decision: new Set(['decision-table', 'cause-effect']),
  state: new Set(['state-transition']),
  permission: new Set(['state-transition', 'scenario', 'business-process']),
  data: new Set([
    'data-integrity',
    'data-consistency',
    'uniqueness',
    'idempotency',
    'transaction-integrity',
    'data-migration',
    'data-recovery',
    'pairwise',
    'orthogonal-array',
    'n-wise',
    'parameter-combination',
  ]),
  exception: new Set([
    'null',
    'invalid-value',
    'out-of-range',
    'timeout',
    'network-failure',
    'retry',
    'partial-success',
    'concurrency',
    'resource-exhaustion',
    'exception-recovery',
  ]),
  interface: new Set([
    'scenario',
    'boundary-value',
    'equivalence-partitioning',
  ]),
  quality: new Set([
    'performance',
    'reliability',
    'compatibility',
    'usability',
    'maintainability',
    'scalability',
    'observability',
  ]),
  security: new Set(['security', 'adversarial']),
  time: new Set(['boundary-value', 'scenario']),
  i18n: new Set(['boundary-value', 'scenario']),
};

/** G2：coverage_targets 必须声明 family/风险层，方法需覆盖声明的维度。 */
function _strategyCoverageBlockers(artifacts: Obj, strategy: Obj): string[] {
  const blockers: string[] = [];
  const targets = strategy['coverage_targets'];
  if (!isDict(targets) || Object.keys(targets).length === 0) {
    return ['策略：coverage_targets 缺失，无法声明覆盖目标'];
  }
  const nested = isDict(targets['families']) ? targets['families'] : {};

  const declaredFamilies = (): Set<string> => {
    const scalarKeys = new Set([
      'requirements',
      'obligations',
      'point_obligation_coverage_min',
      'g3_point_obligation_coverage_min',
      'g3',
      'risk_tiers',
      'tiers',
    ]);
    const found = new Set(
      Object.keys(targets)
        .filter((key) => !scalarKeys.has(key))
        .map(_familyId),
    );
    for (const key of Object.keys(nested)) found.add(_familyId(key));
    return found;
  };

  const familiesDeclared = declaredFamilies();
  const methodNames = new Set<string>();
  for (const method of Array.isArray(strategy['methods'])
    ? strategy['methods']
    : []) {
    if (!isDict(method)) continue;
    // 策略可以用 id 承载 catalog 方法 ID、name 承载显示名。
    for (const key of ['id', 'name']) {
      if (_truthy(method[key])) methodNames.add(pyStr(method[key]));
    }
  }
  const testDimensions = (
    Array.isArray(strategy['test_dimensions'])
      ? strategy['test_dimensions']
      : []
  ).filter(
    (item: unknown): item is string =>
      typeof item === 'string' && Boolean(item),
  );
  for (const rawDimension of testDimensions) {
    const family = _familyId(rawDimension);
    if (!family) continue;
    if (!familiesDeclared.has(family)) {
      blockers.push(
        `策略：family ${family} 未在 coverage_targets 声明目标`,
      );
    }
    const expectedMethods = _FAMILY_METHODS[family];
    if (
      expectedMethods &&
      ![...methodNames].some((name) => expectedMethods.has(name))
    ) {
      blockers.push(`策略：family ${family} 没有对应的测试方法`);
    }
  }

  // 台账已在场时复用 QA-COV-116，保证 family 与风险层目标齐全。
  if (_rows(artifacts, 'coverage_obligation_ir', 'obligations').length > 0) {
    const validator = VALIDATORS['coverage_targets_declared'];
    if (typeof validator === 'function') {
      blockers.push(...validator({ id: 'QA-COV-116' }, artifacts));
    }
  }
  return blockers;
}

function _checkG3(artifacts: Obj): [string[], string[]] {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const requirements = _rows(artifacts, 'requirement_ir', 'requirements');
  const points = _rows(artifacts, 'test_point_ir', 'test_points');

  if (requirements.length === 0) {
    blockers.push('需求 IR 缺失或为空');
  }
  if (points.length === 0) {
    blockers.push('测试点 IR 缺失或为空');
  }

  const pointsByRequirement: Record<string, Obj[]> = {};
  for (const point of points) {
    for (const requirementId of Array.isArray(point['requirement_ids'])
      ? point['requirement_ids']
      : []) {
      const key = String(requirementId);
      if (!pointsByRequirement[key]) pointsByRequirement[key] = [];
      pointsByRequirement[key].push(point);
    }
  }

  // Legacy profile：按需求维度的合法性检查。obligation-v1 下覆盖义务台账才是
  // 唯一覆盖来源，分片设计也以义务为单位；再用需求维度类别做门槛会与台账冲突。
  if (!_coverageActive(artifacts)) {
    for (const requirement of requirements) {
      const requirementId = requirement['id'];
      if (!requirementId) {
        blockers.push('存在缺少 id 的需求');
        continue;
      }
      const linked = pointsByRequirement[String(requirementId)] ?? [];

      if (requirement['priority'] === 'P0' && linked.length === 0) {
        blockers.push(`${requirementId}：P0 需求没有测试点`);
      }

      if (
        _truthy(requirement['boundaries']) &&
        !linked.some((point) => point['category'] === 'boundary')
      ) {
        blockers.push(`${requirementId}：边界条件没有边界测试点`);
      }

      if (
        _truthy(requirement['roles']) &&
        !linked.some((point) => point['category'] === 'permission')
      ) {
        blockers.push(`${requirementId}：角色/权限没有权限测试点`);
      }

      if (
        _truthy(requirement['exceptions']) &&
        !linked.some((point) => point['category'] === 'exception')
      ) {
        blockers.push(`${requirementId}：异常路径没有异常测试点`);
      }

      if (
        _truthy(requirement['states']) &&
        !linked.some((point) => point['category'] === 'state')
      ) {
        blockers.push(`${requirementId}：状态变化没有状态测试点`);
      }
    }
  }

  if (_coverageActive(artifacts)) {
    const ledger = artifacts['coverage_obligation_ir'];
    if (!isDict(ledger)) {
      blockers.push(_missingLedgerBlocker(artifacts));
    } else {
      blockers.push(..._sealedLedgerBlockers(ledger));
    }
    const obligations = _rows(
      artifacts,
      'coverage_obligation_ir',
      'obligations',
    );
    if (obligations.length === 0) {
      blockers.push('覆盖义务台账为空');
    }
    const knownIds = new Set(obligations.map(_obligationId));

    const summary = isDict(ledger) ? ledger['summary'] : null;
    if (
      isDict(summary) &&
      OBLIGATION_STATUSES.some((status) => status in summary)
    ) {
      const counts = _statusCounts(obligations);
      for (const status of OBLIGATION_STATUSES) {
        if (status in summary && summary[status] !== counts[status]) {
          blockers.push(`台账 summary 计数与明细不一致：${status}`);
        }
      }
    }

    for (const point of points) {
      for (const obligationId of Array.isArray(
        point['coverage_obligation_ids'],
      )
        ? point['coverage_obligation_ids']
        : []) {
        if (
          typeof obligationId === 'string' &&
          obligationId &&
          !knownIds.has(obligationId)
        ) {
          const pointId = 'id' in point ? point['id'] : '<unknown>';
          blockers.push(
            `${pointId}：引用未知覆盖义务 ${obligationId}`,
          );
        }
      }
    }

    const pointEvidence = _pointEvidenceIndex(artifacts);
    for (const obligation of obligations) {
      const obligationId = _obligationId(obligation);
      const status = obligation['status'];
      if (status === 'point_covered') {
        const entries = pointEvidence[obligationId] ?? [];
        if (
          entries.length === 0 ||
          !entries.some((entry) => verify_evidence(obligation, entry))
        ) {
          blockers.push(
            `${obligationId}：point_covered 义务缺少匹配的` +
              '测试点证据',
          );
        }
      }
      const risk = String(
        _truthy(obligation['risk_level']) ? obligation['risk_level'] : '',
      ).toUpperCase();
      if (!_HIGH_RISK.has(risk)) continue;
      if (status === 'uncovered') {
        blockers.push(`${obligationId}：${risk} 义务在 G3 仍未覆盖`);
      } else if (status === 'stale') {
        blockers.push(
          `${obligationId}：${risk} 义务为 stale，需重新调和`,
        );
      } else if (!_G3_HIGH_RISK_ALLOWED.has(status)) {
        blockers.push(
          `${obligationId}：${risk} 义务状态 ${pyRepr(status)} 不满足 G3`,
        );
      }
    }

    const target = _pointTarget(artifacts['strategy_ir']);
    if (target !== null) {
      const value = isDict(ledger)
        ? (coverage_metrics(ledger)['point_obligation_coverage'] ?? 0.0)
        : 0.0;
      if (value + 1e-9 < target) {
        blockers.push(
          `点级覆盖率 ${value.toFixed(3)} 低于 G3 目标 ${target.toFixed(3)}`,
        );
      }
    }

    // 策略已在场时，在 G3 上执行覆盖目标与重复处置规则。
    if (isDict(artifacts['strategy_ir'])) {
      for (const validation of [
        'coverage_targets_declared',
        'no_duplicate_obligation_disposition',
      ]) {
        const validator = VALIDATORS[validation];
        if (typeof validator === 'function') {
          blockers.push(...validator({ id: validation }, artifacts));
        }
      }
    }
  }

  return [blockers, warnings];
}

function _checkChangeG1(artifacts: Obj): [string[], string[]] {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const changeIr = artifacts['change_ir'];
  if (!isDict(changeIr) || !_truthy(changeIr['changes'])) {
    blockers.push('变更 IR 缺失或为空');
    return [blockers, warnings];
  }

  for (const change of Array.isArray(changeIr['changes'])
    ? changeIr['changes']
    : []) {
    if (!isDict(change)) continue;
    const changeId = 'change_id' in change ? change['change_id'] : '<unknown>';
    if (change['change_type'] === 'CONFLICT') {
      blockers.push(`${changeId}：存在未解决的文档冲突`);
    }
    if (change['requires_confirmation'] === true) {
      blockers.push(`${changeId}：需要用户确认`);
    }
  }
  return [blockers, warnings];
}

function _checkChangeG4(artifacts: Obj): [string[], string[]] {
  const blockers: string[] = [];
  const warnings: string[] = [];

  const verification = artifacts['unaffected_verification'];
  if (!isDict(verification)) {
    blockers.push('缺少确定性的未受影响资产校验');
  } else if (verification['verification_status'] !== 'pass') {
    blockers.push('未受影响资产校验失败');
  }

  const report = artifacts['regression_report'];
  if (!isDict(report)) {
    blockers.push('缺少回归报告');
    return [blockers, warnings];
  }

  if (report['review_status'] !== 'COMPLETE') {
    blockers.push('回归报告未完成');
  }
  if (report['verdict'] !== 'pass') {
    blockers.push(`回归结论为 ${pyRepr(report['verdict'])}，不是 'pass'`);
  }
  if (!_truthy(report['unaffected_assets_verified'])) {
    blockers.push('未验证未受影响资产保持不变');
  }
  if (_truthy(report['regressions'])) {
    blockers.push('回归报告包含回归项');
  }

  return [blockers, warnings];
}

export function check_gate(
  gate: string,
  artifacts: Obj,
  checkedAt = '1970-01-01T00:00:00Z',
): Obj {
  const normalized = gate.toUpperCase();
  let blockers: string[];
  let warnings: string[];
  if (normalized === 'G1') {
    [blockers, warnings] = _checkG1(artifacts);
  } else if (normalized === 'G2') {
    [blockers, warnings] = _checkG2(artifacts);
  } else if (normalized === 'G3') {
    [blockers, warnings] = _checkG3(artifacts);
  } else if (normalized === 'G4') {
    [blockers, warnings] = _checkG4(artifacts);
  } else if (normalized === 'G5') {
    [blockers, warnings] = _checkG5(artifacts);
  } else if (normalized === 'C-G1') {
    [blockers, warnings] = _checkChangeG1(artifacts);
  } else if (normalized === 'C-G4') {
    [blockers, warnings] = _checkChangeG4(artifacts);
  } else {
    throw new ValueError(`不支持的门禁：${gate}`);
  }

  return {
    gate: normalized,
    status: blockers.length > 0 ? 'fail' : 'pass',
    blockers,
    warnings,
    checked_at: checkedAt,
  };
}

export const checkGate = check_gate;
