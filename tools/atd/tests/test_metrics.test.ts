import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compute_change_metrics, compute_design_metrics, near_duplicate_warnings } from '../metrics.js';
import { build_traceability } from '../traceability.js';

function design_artifacts(): any {
  return {
    requirement_ir: {
      requirements: [
        {
          id: 'REQ-1',
          trust_level: 'explicit_requirement',
          status: 'active',
          acceptance_criteria: ['accepted'],
        },
        {
          id: 'REQ-2',
          trust_level: 'pending_assumption',
          status: 'active',
          acceptance_criteria: [],
        },
      ],
    },
    business_rule_ir: {
      rules: [{ id: 'BR-1' }, { id: 'BR-2' }],
    },
    test_point_ir: {
      test_points: [
        {
          id: 'TP-1',
          requirement_ids: ['REQ-1'],
          rule_ids: ['BR-1'],
        },
      ],
    },
    test_case_ir: {
      test_cases: [
        { case_id: 'TC-1', test_point_ids: ['TP-1'] },
        { case_id: 'TC-1', test_point_ids: ['TP-1'] },
      ],
    },
  };
}

test('coverage duplicates and assumptions', () => {
  const artifacts = design_artifacts();
  const traceability = build_traceability(artifacts);
  const metrics = compute_design_metrics(artifacts, traceability);
  assert.equal(metrics['requirement_coverage'], 0.5);
  assert.equal(metrics['test_point_coverage'], 1.0);
  assert.equal(metrics['business_rule_coverage'], 0.5);
  assert.equal(metrics['acceptance_criteria_coverage'], 0.5);
  assert.equal(metrics['duplicate_rate'], 0.5);
  assert.equal(metrics['unsupported_assumption_rate'], 0.5);
  assert.equal(metrics['traceability_completeness'], 1.0);
});

test('empty artifacts', () => {
  const metrics = compute_design_metrics(
    {},
    {
      nodes: [],
      coverage: {
        requirements: { total: 0, covered: 0 },
        test_points: { total: 0, covered: 0 },
        test_cases: { total: 0 },
      },
      orphans: {
        business_rules: [],
        test_points: [],
        test_cases: [],
      },
    },
  );
  assert.equal(metrics['requirement_coverage'], 0.0);
  assert.equal(metrics['duplicate_rate'], 0.0);
});

test('obligation metrics default without ledger', () => {
  const artifacts = design_artifacts();
  const metrics = compute_design_metrics(artifacts, build_traceability(artifacts));
  assert.equal(metrics['obligation_total'], 0);
  assert.equal(metrics['obligation_disposition_completeness'], 1.0);
  assert.equal(metrics['obligation_evidence_coverage'], 1.0);
  assert.equal(metrics['risk_coverage_weighted'], 1.0);
  assert.equal(metrics['risk_closure_weighted'], 1.0);
  assert.equal(metrics['case_quality_machine_checks_pass_rate'], 1.0);
});

test('action and impact counts', () => {
  const changeSet = {
    changes: [
      { asset_id: 'A', action: 'MODIFIED' },
      { asset_id: 'B', action: 'UNCHANGED' },
      { asset_id: 'C', action: 'ADDED' },
      { asset_id: 'D', action: 'OBSOLETE' },
    ],
  };
  const impact = {
    affected_assets: [
      { asset_id: 'A', impact_level: 'HIGH' },
      { asset_id: 'C', impact_level: 'MEDIUM' },
    ],
  };
  const metrics = compute_change_metrics(changeSet, impact);
  assert.equal(metrics['action_counts']['MODIFIED'], 1);
  assert.equal(metrics['action_counts']['UNCHANGED'], 1);
  assert.equal(metrics['impact_level_counts']['HIGH'], 1);
  assert.equal(metrics['affected_assets'], 2);
});

test('near duplicate pairs are reported as warnings', () => {
  const cases = [
    {
      case_id: 'TC-1',
      steps: ['提交金额为 0 的订单'],
      expected_results: ['返回 HTTP 400'],
    },
    {
      case_id: 'TC-2',
      steps: ['提交金额为 0 的订单'],
      expected_results: ['返回 HTTP 400'],
    },
    {
      case_id: 'TC-3',
      steps: ['提交有效金额 200 的订单'],
      expected_results: ['创建成功'],
    },
  ];
  assert.equal(near_duplicate_warnings(cases), 1);
});
