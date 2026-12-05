/**
 * 覆盖项目录、义务生成、台账与指标的公共入口。
 *
 * 该文件重新导出 Python ``tools/atd/coverage.py`` 的全部公开名字
 * （含以下划线开头的辅助函数），并额外提供 camelCase 别名，供其他
 * TypeScript 模块使用。
 */
export * from './coverage-core.js';
export * from './coverage-generators.js';
export * from './coverage-ledger.js';

import {
  compute_obligation_id,
  determine_tier,
  evaluate_predicate,
  load_catalog,
  load_catalog_dict,
  typed_target_key,
} from './coverage-core.js';
import {
  covered_tuples,
  derive_obligations,
  extract_parameters,
  generate_tuples,
} from './coverage-generators.js';
import {
  _source_artifact_hashes,
  build_ledger,
  collect_exclusions,
  compute_intent_hash,
  coverage_metrics,
  load_coverage_context,
  merge_reviewer_obligations,
  merge_risk_obligations,
  sanitize_review_input,
  verify_evidence,
} from './coverage-ledger.js';

export const loadCatalog = load_catalog;
export const loadCatalogDict = load_catalog_dict;
export const evaluatePredicate = evaluate_predicate;
export const typedTargetKey = typed_target_key;
export const computeObligationId = compute_obligation_id;
export const determineTier = determine_tier;
export const deriveObligations = derive_obligations;
export const extractParameters = extract_parameters;
export const generateTuples = generate_tuples;
export const coveredTuples = covered_tuples;
export const buildLedger = build_ledger;
export const collectExclusions = collect_exclusions;
export const coverageMetrics = coverage_metrics;
export const loadCoverageContext = load_coverage_context;
export const verifyEvidence = verify_evidence;
export const computeIntentHash = compute_intent_hash;
export const sanitizeReviewInput = sanitize_review_input;
export const mergeReviewerObligations = merge_reviewer_obligations;
export const mergeRiskObligations = merge_risk_obligations;
export const sourceArtifactHashes = _source_artifact_hashes;
