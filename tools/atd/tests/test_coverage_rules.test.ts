/** 覆盖义务规则（QA-COV-101..116）与校验器分发表测试。 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { build_ledger, derive_obligations, load_catalog } from '../coverage.js';
import {
  VALIDATORS,
  check_rule_compliance,
  load_rules,
  select_rules,
  validate_rules,
} from '../rules.js';
import { repoPath } from './helpers.js';

type Obj = Record<string, any>;

const ROOT = repoPath();
const CATALOG = load_catalog(join(ROOT, 'coverage', 'catalog.yaml'));

function rule(ruleId: string, validations: string[], overrides: Obj = {}): Obj {
  return { id: ruleId, validation: validations, type: 'mandatory', ...overrides };
}

function obligation(
  obligationId = 'COB-1',
  status = 'covered',
  family = 'boundary',
  risk = 'HIGH',
  overrides: Obj = {},
): Obj {
  return {
    obligation_id: obligationId,
    status,
    family,
    risk_level: risk,
    target: { type: 'requirement', id: 'REQ-1' },
    coverage_item: 'min',
    required_evidence: [],
    covered_by: { test_point_ids: [], test_case_ids: [] },
    ...overrides,
  };
}

function artifacts(obligations: Obj[], extra: Obj = {}): Obj {
  return { coverage_obligation_ir: { obligations: [...obligations] }, ...extra };
}

function check(ruleId: string, validation: string, data: Obj): string[] {
  return check_rule_compliance(rule(ruleId, [validation]), data);
}

function parameterArtifacts(strength = 2): Obj {
  return {
    test_model_ir: {
      schema_version: '2.0',
      models: [{
        id: 'TM-PARAMS',
        type: 'parameter_model',
        parameters: [
          { name: 'channel', levels: ['web', 'app', 'api'] },
          { name: 'currency', levels: ['CNY', 'USD'] },
          { name: 'vip', levels: [true, false] },
        ],
        strength,
      }],
    },
    requirement_ir: {
      schema_version: '2.0',
      requirements: [{
        id: 'REQ-PARAM',
        title: 'checkout',
        description: 'd',
        type: 'functional',
        priority: 'P1',
        acceptance_criteria: ['ok'],
        source_refs: [{ document: 'PRD-1' }],
        trust_level: 'explicit_requirement',
        confidence: 1.0,
        status: 'active',
      }],
    },
  };
}

function isTupleObligation(item: Obj): boolean {
  return (
    String(item['dimension_id'] ?? '') === 'PARAM' ||
    String(item['coverage_item'] ?? '').startsWith('tuple:')
  );
}

function tupleLedger(source: Obj, covered = false): Obj {
  const obligations = derive_obligations(source, CATALOG);
  if (covered) {
    for (const item of obligations) {
      if (isTupleObligation(item)) item['status'] = 'covered';
    }
  }
  return build_ledger(obligations, source, { catalog_version: '1.0.0' });
}

// -- 分发表基础 -------------------------------------------------------------

test('test_uncovered_obligation_blocks', () => {
  const errors = check_rule_compliance(
    rule('QA-COV-101', ['obligation_all_dispositioned']),
    {
      coverage_obligation_ir: {
        obligations: [{ obligation_id: 'COB-1', status: 'uncovered' }],
      },
    },
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
});

test('test_covered_obligation_needs_matching_evidence', () => {
  const errors = check_rule_compliance(
    rule('QA-COV-102', ['covered_obligation_has_evidence']),
    {
      coverage_obligation_ir: {
        obligations: [{
          obligation_id: 'COB-1',
          status: 'covered',
          required_evidence: [{ field: 'x', match: 'equals' }],
        }],
      },
      test_case_ir: {
        test_cases: [{
          case_id: 'TC-1',
          coverage_obligation_ids: ['COB-1'],
          coverage_evidence: [{ obligation_id: 'COB-1' }],
        }],
      },
    },
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
});

test('test_unknown_validator_fails_closed', () => {
  const errors = check_rule_compliance(rule('QA-X', ['no_such_validator']), {});
  assert.ok(errors.some((error) => error.includes('未知')));
});

test('test_validator_dispatch_table_covers_all_cov_names', () => {
  const expected = [
    'obligation_all_dispositioned',
    'covered_obligation_has_evidence',
    'risk_obligation_status_complete',
    'boundary_coverage_complete',
    'decision_rule_coverage_complete',
    'state_transition_coverage_complete',
    'permission_matrix_coverage_complete',
    'data_lifecycle_coverage_complete',
    'interface_operation_coverage_complete',
    'exception_coverage_complete',
    'combinatorial_strength_met',
    'no_duplicate_obligation_disposition',
    'pending_blocks_high_risk',
    'waiver_approved_for_na',
    'reviewer_obligations_addressed',
    'coverage_targets_declared',
  ];
  for (const name of expected) {
    assert.ok(name in VALIDATORS, name);
  }
});

// -- legacy 保护 ------------------------------------------------------------

test('test_legacy_v1_artifact_is_skipped', () => {
  const data = artifacts([obligation('COB-1', 'uncovered')]);
  data['test_case_ir'] = { schema_version: '1.0', test_cases: [] };
  for (const validation of [
    'obligation_all_dispositioned',
    'covered_obligation_has_evidence',
    'pending_blocks_high_risk',
    'coverage_targets_declared',
  ]) {
    assert.deepEqual(
      check('QA-COV-X', validation, data),
      [],
      validation,
    );
  }
});

test('test_missing_ledger_is_skipped', () => {
  assert.deepEqual(check('QA-COV-X', 'obligation_all_dispositioned', {}), []);
  assert.deepEqual(
    check('QA-COV-X', 'obligation_all_dispositioned', {
      test_case_ir: { schema_version: '2.0', test_cases: [] },
    }),
    [],
  );
});

test('test_v2_marker_without_explicit_version_is_evaluated', () => {
  const data = artifacts([obligation('COB-1', 'uncovered')]);
  data['test_case_ir'] = {
    test_cases: [{
      case_id: 'TC-1',
      coverage_obligation_ids: ['COB-1'],
      coverage_evidence: [],
    }],
  };
  assert.ok(check('QA-COV-101', 'obligation_all_dispositioned', data).length > 0);
});

// -- 101 / 102 --------------------------------------------------------------

test('test_dispositioned_statuses_pass', () => {
  const rows = [
    obligation('COB-1', 'covered'),
    obligation('COB-2', 'not_applicable', 'data'),
    obligation('COB-3', 'waived', 'exception'),
    obligation('COB-4', 'pending', 'time', 'MEDIUM'),
  ];
  assert.deepEqual(
    check('QA-COV-101', 'obligation_all_dispositioned', artifacts(rows)),
    [],
  );
});

test('test_matching_evidence_passes', () => {
  const data = artifacts([obligation('COB-1', 'covered', 'boundary', 'HIGH', {
    required_evidence: [{ field: 'x', match: 'equals' }],
    expected_values: { x: 1 },
  })]);
  data['test_case_ir'] = {
    schema_version: '2.0',
    test_cases: [{
      case_id: 'TC-1',
      coverage_obligation_ids: ['COB-1'],
      coverage_evidence: [{ obligation_id: 'COB-1', x: 1 }],
    }],
  };
  assert.deepEqual(
    check('QA-COV-102', 'covered_obligation_has_evidence', data),
    [],
  );
});

// -- 103 --------------------------------------------------------------------

test('test_high_risk_pending_is_not_closed', () => {
  const errors = check(
    'QA-COV-103',
    'risk_obligation_status_complete',
    artifacts([obligation('COB-1', 'pending', 'boundary', 'CRITICAL')]),
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
});

// -- 104..110 家族完整性 ----------------------------------------------------

test('test_boundary_obligation_needs_terminal_and_expected_values', () => {
  const errors = check(
    'QA-COV-104',
    'boundary_coverage_complete',
    artifacts([obligation('COB-1', 'point_covered', 'boundary', 'HIGH', {
      required_evidence: [{ field: 'boundary_value', match: 'equals' }],
    })]),
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
  assert.ok(errors.some((error) => error.includes('boundary_value')));
  const good = obligation('COB-1', 'covered', 'boundary', 'HIGH', {
    required_evidence: [{ field: 'boundary_value', match: 'equals' }],
    expected_values: { boundary_value: 0 },
  });
  assert.deepEqual(
    check('QA-COV-104', 'boundary_coverage_complete', artifacts([good])),
    [],
  );
});

test('test_decision_obligation_must_be_dispositioned', () => {
  const errors = check(
    'QA-COV-105',
    'decision_rule_coverage_complete',
    artifacts([obligation('COB-1', 'uncovered', 'decision', 'HIGH', {
      coverage_item: 'rule',
    })]),
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
});

test('test_state_valid_transition_requires_invalid_transition', () => {
  const valid = obligation('COB-V', 'covered', 'state', 'HIGH', {
    coverage_item: 'transition_valid',
    target: { type: 'state', id: 'TM-1' },
  });
  const errors = check(
    'QA-COV-106',
    'state_transition_coverage_complete',
    artifacts([valid]),
  );
  assert.ok(errors.some((error) => error.includes('transition_invalid')));
  const invalid = obligation('COB-I', 'covered', 'state', 'HIGH', {
    coverage_item: 'transition_invalid',
    target: { type: 'state', id: 'TM-1' },
  });
  assert.deepEqual(
    check(
      'QA-COV-106',
      'state_transition_coverage_complete',
      artifacts([valid, invalid]),
    ),
    [],
  );
});

test('test_permission_allow_requires_deny', () => {
  const allow = obligation('COB-A', 'covered', 'permission', 'HIGH', {
    coverage_item: 'allow',
    target: { type: 'permission', id: 'TM-ROLE' },
  });
  const errors = check(
    'QA-COV-107',
    'permission_matrix_coverage_complete',
    artifacts([allow]),
  );
  assert.ok(errors.some((error) => error.includes('deny')));
  const deny = obligation('COB-D', 'covered', 'permission', 'HIGH', {
    coverage_item: 'deny',
    target: { type: 'permission', id: 'TM-ROLE' },
  });
  assert.deepEqual(
    check(
      'QA-COV-107',
      'permission_matrix_coverage_complete',
      artifacts([allow, deny]),
    ),
    [],
  );
});

test('test_data_lifecycle_requires_all_crud_items', () => {
  const create = obligation('COB-C', 'covered', 'data', 'HIGH', {
    coverage_item: 'create',
    target: { type: 'data_entity', id: 'order' },
  });
  const errors = check(
    'QA-COV-108',
    'data_lifecycle_coverage_complete',
    artifacts([create]),
  );
  assert.ok(errors.some((error) => error.includes('生命周期')));
  const rows = [
    create,
    ...['read', 'update', 'delete'].map((item) => obligation(
      `COB-${item}`,
      'covered',
      'data',
      'HIGH',
      {
        coverage_item: item,
        target: { type: 'data_entity', id: 'order' },
      },
    )),
  ];
  assert.deepEqual(
    check(
      'QA-COV-108',
      'data_lifecycle_coverage_complete',
      artifacts(rows),
    ),
    [],
  );
});

test('test_interface_operation_is_required', () => {
  const param = obligation('COB-P', 'covered', 'interface', 'HIGH', {
    coverage_item: 'parameter_required',
    target: { type: 'interface', operation_id: 'IF-1' },
  });
  const errors = check(
    'QA-COV-109',
    'interface_operation_coverage_complete',
    artifacts([param]),
  );
  assert.ok(errors.some((error) => error.includes('operation')));
  const op = obligation('COB-O', 'covered', 'interface', 'HIGH', {
    coverage_item: 'operation',
    target: { type: 'interface', operation_id: 'IF-1' },
  });
  assert.deepEqual(
    check(
      'QA-COV-109',
      'interface_operation_coverage_complete',
      artifacts([param, op]),
    ),
    [],
  );
});

test('test_exception_pending_high_risk_blocks', () => {
  const errors = check(
    'QA-COV-110',
    'exception_coverage_complete',
    artifacts([obligation('COB-E', 'pending', 'exception', 'HIGH')]),
  );
  assert.ok(errors.some((error) => error.includes('COB-E')));
  assert.deepEqual(
    check(
      'QA-COV-110',
      'exception_coverage_complete',
      artifacts([obligation('COB-E', 'covered', 'exception', 'HIGH')]),
    ),
    [],
  );
});

// -- 111 --------------------------------------------------------------------

test('test_tuple_coverage_computed_from_real_ledger', () => {
  const source = parameterArtifacts();
  const low = {
    coverage_obligation_ir: tupleLedger(source),
    test_model_ir: source['test_model_ir'],
  };
  const errors = check('QA-COV-111', 'combinatorial_strength_met', low);
  assert.ok(
    errors.some((error) => error.includes('tuple_coverage')),
    JSON.stringify(errors),
  );
  const good = {
    coverage_obligation_ir: tupleLedger(source, true),
    test_model_ir: source['test_model_ir'],
  };
  assert.deepEqual(
    check('QA-COV-111', 'combinatorial_strength_met', good),
    [],
  );
});

test('test_declared_strength_below_pairwise_fails', () => {
  const source = parameterArtifacts(1);
  const data = {
    coverage_obligation_ir: tupleLedger(source, true),
    test_model_ir: source['test_model_ir'],
  };
  const errors = check('QA-COV-111', 'combinatorial_strength_met', data);
  assert.ok(
    errors.some(
      (error) => error.includes('组合强度') || error.includes('pairwise'),
    ),
    JSON.stringify(errors),
  );
});

test('test_param_model_missing_is_not_silently_ignored', () => {
  const source = {
    interface_ir: {
      schema_version: '2.0',
      interfaces: [{
        id: 'IF-P',
        parameters: [
          { name: 'channel', enum: ['web', 'app'] },
          { name: 'currency', enum: ['CNY', 'USD'] },
          { name: 'vip', enum: ['a', 'b'] },
        ],
      }],
    },
  };
  const obligations = derive_obligations(source, CATALOG);
  const ledger = build_ledger(obligations, source, { catalog_version: '1.0.0' });
  const errors = check(
    'QA-COV-111',
    'combinatorial_strength_met',
    { coverage_obligation_ir: ledger },
  );
  assert.ok(
    errors.some((error) => error.includes('parameter_model')),
    JSON.stringify(errors),
  );
});

// -- 112 --------------------------------------------------------------------

test('test_duplicate_obligation_and_disposition_detected', () => {
  const errors = check(
    'QA-COV-112',
    'no_duplicate_obligation_disposition',
    artifacts([obligation('COB-1'), obligation('COB-1')]),
  );
  assert.ok(errors.some((error) => error.includes('重复')));
  const data = artifacts([obligation('COB-1')]);
  data['coverage_disposition_ir'] = {
    dispositions: [
      {
        obligation_id: 'COB-1',
        requested_disposition: 'pending',
        rationale: 'q',
        question: 'q',
      },
      {
        obligation_id: 'COB-1',
        requested_disposition: 'pending',
        rationale: 'q',
        question: 'q',
      },
    ],
  };
  assert.ok(
    check('QA-COV-112', 'no_duplicate_obligation_disposition', data)
      .some((error) => error.includes('重复')),
  );
});

// -- 113 --------------------------------------------------------------------

test('test_pending_blocks_high_risk_only', () => {
  const errors = check(
    'QA-COV-113',
    'pending_blocks_high_risk',
    artifacts([obligation('COB-H', 'pending', 'boundary', 'HIGH')]),
  );
  assert.ok(errors.some((error) => error.includes('COB-H')));
  assert.deepEqual(
    check(
      'QA-COV-113',
      'pending_blocks_high_risk',
      artifacts([obligation('COB-M', 'pending', 'boundary', 'MEDIUM')]),
    ),
    [],
  );
});

// -- 114 --------------------------------------------------------------------

test('test_na_requires_approved_waiver', () => {
  const na = obligation('COB-1', 'not_applicable', 'boundary', 'HIGH');
  const errors = check(
    'QA-COV-114',
    'waiver_approved_for_na',
    artifacts([na]),
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
  const data = artifacts([na]);
  data['coverage_waiver'] = {
    waivers: [{
      waiver_id: 'WVR-1',
      obligation_id: 'COB-1',
      risk_level: 'HIGH',
      approved_by: ['qa-lead'],
      expires_at: '2099-01-01T00:00:00Z',
      residual_risk_owner: 'owner@example.com',
    }],
  };
  assert.deepEqual(
    check('QA-COV-114', 'waiver_approved_for_na', data),
    [],
  );
  const proposed = obligation('COB-2', 'not_applicable_proposed', 'boundary', 'LOW');
  assert.ok(
    check('QA-COV-114', 'waiver_approved_for_na', artifacts([proposed]))
      .length > 0,
  );
});

test('test_low_na_requires_reviewer_disposition', () => {
  const na = obligation('COB-1', 'not_applicable', 'boundary', 'LOW');
  assert.ok(
    check('QA-COV-114', 'waiver_approved_for_na', artifacts([na])).length > 0,
  );
  const data = artifacts([na]);
  data['coverage_disposition_ir'] = {
    dispositions: [{
      obligation_id: 'COB-1',
      requested_disposition: 'not_applicable',
      rationale: 'reviewer confirmed',
    }],
  };
  assert.deepEqual(
    check('QA-COV-114', 'waiver_approved_for_na', data),
    [],
  );
});

// -- 115 --------------------------------------------------------------------

test('test_reviewer_obligations_must_be_addressed', () => {
  const review = {
    coverage_obligation_ir: { obligations: [] },
    review_obligations: {
      obligations: [{
        obligation_id: 'COB-R',
        family: 'reviewer',
        coverage_item: 'adversarial',
        target: { type: 'module', id: 'M1' },
        required_evidence: [{ field: 'scenario' }],
        source_refs: [{ document: 'review' }],
        rationale: 'independent omission',
      }],
    },
  };
  const errors = check(
    'QA-COV-115',
    'reviewer_obligations_addressed',
    review,
  );
  assert.ok(errors.some((error) => error.includes('COB-R')));
  const data = {
    ...review,
    ...artifacts([obligation('COB-R', 'covered', 'reviewer')]),
  };
  assert.deepEqual(
    check('QA-COV-115', 'reviewer_obligations_addressed', data),
    [],
  );
});

// -- 116 --------------------------------------------------------------------

test('test_coverage_targets_must_declare_family_and_tier', () => {
  const data = artifacts([obligation('COB-1', 'covered', 'boundary', 'HIGH')]);
  data['strategy_ir'] = { coverage_targets: {} };
  const errors = check(
    'QA-COV-116',
    'coverage_targets_declared',
    data,
  );
  assert.ok(errors.some((error) => error.includes('boundary')));
  data['strategy_ir'] = {
    coverage_targets: { boundary: { HIGH: '100%' } },
  };
  assert.deepEqual(
    check('QA-COV-116', 'coverage_targets_declared', data),
    [],
  );
});

// -- 规则文件与可选字段 -----------------------------------------------------

test('test_all_rule_files_are_valid', () => {
  const rules = load_rules(join(ROOT, 'rules', 'global'));
  const byId = new Map<string, Obj>(
    rules.map((item) => [String(item['id']), item]),
  );
  for (let number = 101; number <= 116; number += 1) {
    const ruleId = `QA-COV-${number}`;
    assert.ok(byId.has(ruleId), ruleId);
    const item = byId.get(ruleId)!;
    assert.equal(item['scope'], 'global');
    assert.equal(item['type'], 'mandatory');
    assert.ok(item['condition'], ruleId);
    assert.ok(item['instruction'], ruleId);
    assert.ok(item['validation'], ruleId);
    assert.deepEqual(item['schema_versions'], ['2.0']);
    assert.ok(item['risk_tiers'], ruleId);
    assert.ok(item['severity'], ruleId);
    assert.equal(item['enabled'], true);
    for (const name of item['validation']) {
      assert.ok(name in VALIDATORS, `${ruleId}: ${name}`);
    }
  }
  assert.deepEqual(validate_rules(rules), []);
});

test('test_select_rules_honours_schema_and_risk_facts', () => {
  const item = rule('QA-COV-101', ['obligation_all_dispositioned'], {
    scope: 'global',
    schema_versions: ['2.0'],
    risk_tiers: ['CRITICAL', 'HIGH'],
    enabled: true,
  });
  assert.deepEqual(
    select_rules([item], ['global'], new Set(['schema_version_1'])),
    [],
  );
  assert.deepEqual(
    select_rules([item], ['global'], new Set(['schema_version_2'])),
    [item],
  );
  assert.deepEqual(
    select_rules([item], ['global'], new Set(['risk_tier_LOW'])),
    [],
  );
  assert.deepEqual(
    select_rules([item], ['global'], new Set(['risk_tier_HIGH'])),
    [item],
  );
});
