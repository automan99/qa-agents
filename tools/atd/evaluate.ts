/** 按质量阈值评估一次运行。 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadRunArtifacts } from './artifacts.js';
import { Obj, isDict, pyOr, pyStr, pyTruthy } from './coverage-core.js';
import { compute_design_metrics } from './metrics.js';
import { build_traceability } from './traceability.js';

const _CHECKS: [string, string, 'min' | 'max'][] = [
  ['requirement_coverage', 'requirement_coverage_min', 'min'],
  ['test_point_coverage', 'test_point_coverage_min', 'min'],
  ['business_rule_coverage', 'business_rule_coverage_min', 'min'],
  ['acceptance_criteria_coverage', 'acceptance_criteria_coverage_min', 'min'],
  ['duplicate_rate', 'duplicate_rate_max', 'max'],
  ['unsupported_assumption_rate', 'unsupported_assumption_rate_max', 'max'],
  ['traceability_completeness', 'traceability_completeness_min', 'min'],
  [
    'obligation_disposition_completeness',
    'obligation_disposition_completeness_min',
    'min',
  ],
  ['obligation_evidence_coverage', 'obligation_evidence_coverage_min', 'min'],
  [
    'critical_obligation_evidence_coverage',
    'critical_obligation_evidence_coverage_min',
    'min',
  ],
  ['risk_closure_weighted', 'risk_closure_min', 'min'],
  ['case_quality_machine_checks_pass_rate', 'case_quality_machine_checks_min', 'min'],
];

function _load_run(runDir: string): Obj {
  const path = join(runDir, 'run.json');
  if (!existsSync(path)) return {};
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    return isDict(data) ? data : {};
  } catch {
    return {};
  }
}

function _requires_ledger(run: Obj, artifacts: Obj): boolean {
  const profile = isDict(run) ? run['coverage_profile'] : null;
  if (profile === 'legacy') return false;
  if (pyTruthy(profile)) return true;
  const testCaseIr = artifacts['test_case_ir'];
  return isDict(testCaseIr) && pyStr(testCaseIr['schema_version']) === '2.0';
}

export function evaluate_run(runDir: string, thresholds: Obj): Obj {
  const artifacts = loadRunArtifacts(runDir);
  const run = _load_run(runDir);
  if (pyTruthy(run)) {
    // 指标需要 coverage_profile 判断缺失台账是否属于 v2 缺口。
    artifacts['run'] = run;
  }
  const traceability = build_traceability(artifacts);
  const metrics = compute_design_metrics(artifacts, traceability);

  const failures: string[] = [];
  for (const artifactType of pyOr(thresholds['required_artifacts'], [])) {
    if (!(artifactType in artifacts)) failures.push(`缺少产物：${artifactType}`);
  }
  if (
    _requires_ledger(run, artifacts) &&
    !isDict(artifacts['coverage_obligation_ir'])
  ) {
    failures.push(
      '缺少产物：coverage_obligation_ir（obligation-v1 运行必须提供覆盖义务台账）',
    );
  }

  for (const [metricName, thresholdKey, direction] of _CHECKS) {
    if (!(thresholdKey in thresholds)) continue;
    const value = metrics[metricName] ?? 0.0;
    const limit = thresholds[thresholdKey];
    if (direction === 'min' && value < limit) {
      failures.push(`${metricName}: ${value} < ${limit}`);
    } else if (direction === 'max' && value > limit) {
      failures.push(`${metricName}: ${value} > ${limit}`);
    }
  }

  return {
    run_dir: pyStr(runDir),
    status: failures.length === 0 ? 'pass' : 'fail',
    metrics,
    thresholds,
    failures,
  };
}
