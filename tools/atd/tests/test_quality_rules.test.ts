import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { stringify as yamlStringify } from 'yaml';

import { loadRunArtifacts } from '../artifacts.js';
import { loadJson } from '../common.js';
import {
  VALIDATORS,
  checkRuleCompliance,
  loadRules,
  validateRules,
} from '../rules.js';
import type { Obj } from '../rules.js';
import { repoPath, tempDir } from './helpers.js';

function rule(
  ruleId: string,
  validations: string[],
  extra: Obj = {},
): Obj {
  return {
    id: ruleId,
    validation: validations,
    type: 'mandatory',
    ...extra,
  };
}

function v2Case(caseId = 'TC-1', overrides: Obj = {}): Obj {
  const data: Obj = {
    case_id: caseId,
    objective: '验证金额低于最小值时订单被拒绝',
    preconditions: ['已登录用户'],
    test_data: [{ amount: 0, currency: 'CNY' }],
    steps: ['提交金额为 0 的订单'],
    expected_results: ['HTTP 400，error_code=ERR-AMOUNT-MIN'],
    postconditions: ['订单未创建'],
    environment: ['API v1'],
    pass_fail_criteria: ['HTTP 400', 'error_code=ERR-AMOUNT-MIN'],
    priority: 'P0',
    requirement_ids: ['REQ-ORDER-001'],
    source_refs: [{ document: 'PRD-1', section: '3.2' }],
    coverage_obligation_ids: ['COB-1'],
    coverage_evidence: [
      {
        obligation_id: 'COB-1',
        expected_outcome: 'HTTP 400',
        source_refs: [{ document: 'PRD-1', section: '3.2' }],
      },
    ],
    quality_self_check: Object.fromEntries(
      [
        'correctness',
        'feasibility',
        'necessity',
        'understandability',
        'traceability',
        'consistency',
        'precision',
        'completeness',
        'conciseness',
      ].map((name) => [name, { status: 'pass', note: 'ok' }]),
    ),
  };
  Object.assign(data, overrides);
  return data;
}

function caseArtifacts(...cases: Obj[]): Obj {
  return {
    test_case_ir: { schema_version: '2.0', test_cases: [...cases] },
  };
}

function waiver(overrides: Obj = {}): Obj {
  const data: Obj = {
    waiver_id: 'WVR-1',
    obligation_id: 'COB-1',
    risk_level: 'HIGH',
    reason_code: 'environment_unavailable',
    rationale: 'environment missing',
    residual_risk: 'timeout unverified',
    residual_risk_owner: 'oncall@example.com',
    compensating_verification: [
      {
        type: 'contract_test',
        description: 'timeout mapping',
        evidence_ref: 'TC-1',
      },
    ],
    remediation_plan: { description: 'add env', target_date: '2027-01-01' },
    approved_by: ['qa-lead@example.com'],
    approved_at: '2026-12-04T10:00:00Z',
    expires_at: '2099-01-01T00:00:00Z',
    ledger_digest: 'sha256:abc',
    signature: 'hmac-sha256:0123abcd',
  };
  Object.assign(data, overrides);
  return data;
}

function waiverArtifacts(...waivers: Obj[]): Obj {
  return { coverage_waiver: { waivers: [...waivers] } };
}

function check(
  ruleId: string,
  validation: string,
  artifacts: Obj,
  ruleExtra: Obj = {},
): string[] {
  return checkRuleCompliance(rule(ruleId, [validation], ruleExtra), artifacts);
}

test('test_vague_term_without_value_blocks', () => {
  const errors = checkRuleCompliance(
    rule('QA-CASE-103', ['precision_no_vague_terms']),
    {
      test_case_ir: {
        test_cases: [
          {
            case_id: 'TC-1',
            steps: ['输入合适的金额'],
            test_data: [{ note: 'valid data' }],
          },
        ],
      },
    },
  );
  assert.ok(errors.some((error) => error.includes('TC-1')));
});

test('test_iso_fields_required', () => {
  const errors = checkRuleCompliance(
    rule('QA-CASE-101', ['iso29119_fields_present']),
    {
      test_case_ir: {
        schema_version: '2.0',
        test_cases: [{ case_id: 'TC-1' }],
      },
    },
  );
  assert.ok(errors.length >= 1);
});

test('test_mandatory_rule_cannot_be_disabled', async (t) => {
  const tmp = await tempDir(t);
  const root = tmp.path;
  await mkdir(join(root, 'global'), { recursive: true });
  await writeFile(
    join(root, 'global', 'QA-X.yaml'),
    yamlStringify({
      id: 'QA-X',
      name: 'X',
      scope: 'global',
      type: 'mandatory',
      priority: 1,
      instruction: ['x'],
      enabled: false,
    }),
    'utf8',
  );
  const errors = check(
    'QA-GOV-001',
    'mandatory_rule_not_disabled',
    {},
    { rules_root: root },
  );
  assert.ok(errors.length > 0);
});

test('test_critical_waiver_needs_two_approvers', () => {
  const errors = checkRuleCompliance(
    rule('QA-GOV-006', ['critical_waiver_two_approvers']),
    {
      coverage_waiver: {
        waivers: [
          {
            obligation_id: 'COB-1',
            risk_level: 'CRITICAL',
            approved_by: ['a'],
          },
        ],
      },
    },
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
});

test('test_complete_v2_case_passes_iso_and_objective', () => {
  const data = caseArtifacts(v2Case());
  assert.deepEqual(
    check('QA-CASE-101', 'iso29119_fields_present', data),
    [],
  );
  assert.deepEqual(check('QA-CASE-102', 'objective_traceable', data), []);
});

test('test_objective_must_be_traceable', () => {
  const testCase = v2Case('TC-1', {
    requirement_ids: [],
    source_refs: [],
    coverage_obligation_ids: [],
  });
  const errors = check(
    'QA-CASE-102',
    'objective_traceable',
    caseArtifacts(testCase),
  );
  assert.ok(errors.some((error) => error.includes('TC-1')));
});

test('test_vague_term_with_concrete_value_passes', () => {
  const testCase = {
    case_id: 'TC-1',
    steps: ['正常返回 HTTP 200'],
    test_data: [{ amount: 0 }],
  };
  assert.deepEqual(
    check('QA-CASE-103', 'precision_no_vague_terms', {
      test_case_ir: { test_cases: [testCase] },
    }),
    [],
  );
});

test('test_expected_result_must_be_verifiable', () => {
  const bad = { case_id: 'TC-1', expected_results: ['系统正常工作'] };
  const errors = check('QA-CASE-104', 'expected_results_verifiable', {
    test_case_ir: { test_cases: [bad] },
  });
  assert.ok(errors.some((error) => error.includes('TC-1')));
  const good = {
    case_id: 'TC-1',
    expected_results: ['订单未创建', 'HTTP 400'],
  };
  assert.deepEqual(
    check('QA-CASE-104', 'expected_results_verifiable', {
      test_case_ir: { test_cases: [good] },
    }),
    [],
  );
});

test('test_test_data_must_be_specific', () => {
  const bad = v2Case('TC-1', { test_data: [{ note: 'some data' }] });
  const errors = check(
    'QA-CASE-105',
    'test_data_specific',
    caseArtifacts(bad),
  );
  assert.ok(errors.some((error) => error.includes('TC-1')));
  assert.deepEqual(
    check('QA-CASE-105', 'test_data_specific', caseArtifacts(v2Case())),
    [],
  );
});

test('test_precision_checks_test_data_even_when_steps_are_concrete', () => {
  const testCase = {
    case_id: 'TC-1',
    steps: ['提交订单'],
    test_data: [{ note: 'valid data' }],
  };
  const errors = check('QA-CASE-103', 'precision_no_vague_terms', {
    test_case_ir: { schema_version: '2.0', test_cases: [testCase] },
  });
  assert.ok(errors.some((error) => error.includes('TC-1')));
});

test('test_precision_accepts_vague_word_with_concrete_test_value', () => {
  const testCase = {
    case_id: 'TC-1',
    steps: ['提交订单'],
    test_data: [{ note: 'valid data', amount: 0 }],
  };
  assert.deepEqual(
    check('QA-CASE-103', 'precision_no_vague_terms', {
      test_case_ir: { schema_version: '2.0', test_cases: [testCase] },
    }),
    [],
  );
});

test('test_preconditions_must_be_sufficient', () => {
  const bad = v2Case('TC-1', { preconditions: ['环境已准备好'] });
  const errors = check(
    'QA-CASE-106',
    'preconditions_sufficient',
    caseArtifacts(bad),
  );
  assert.ok(errors.some((error) => error.includes('TC-1')));
  assert.deepEqual(
    check('QA-CASE-106', 'preconditions_sufficient', caseArtifacts(v2Case())),
    [],
  );
});

test('test_environment_postconditions_and_pass_fail_required', () => {
  const bad = v2Case('TC-1', {
    environment: [],
    postconditions: [],
    pass_fail_criteria: [],
  });
  const data = caseArtifacts(bad);
  assert.ok(check('QA-CASE-107', 'environment_present', data).length > 0);
  assert.ok(check('QA-CASE-108', 'postconditions_present', data).length > 0);
  assert.ok(
    check('QA-CASE-109', 'pass_fail_criteria_present', data).length > 0,
  );
});

test('test_duplicate_case_intent_blocks', () => {
  const first = v2Case('TC-1');
  const second = v2Case('TC-2');
  const errors = check(
    'QA-CASE-110',
    'case_intent_unique',
    caseArtifacts(first, second),
  );
  assert.ok(errors.some((error) => error.includes('TC-2')));
});

test('test_declared_intent_hash_must_match_tool_hash', () => {
  const testCase = v2Case('TC-1', { intent_hash: 'not-the-tool-hash' });
  const errors = check(
    'QA-CASE-110',
    'case_intent_unique',
    caseArtifacts(testCase),
  );
  assert.ok(errors.some((error) => error.includes('intent_hash')));
});

test('test_distinct_cases_have_unique_intent', () => {
  const first = v2Case('TC-1');
  const second = v2Case('TC-2', {
    test_data: [{ amount: -1, currency: 'CNY' }],
    expected_results: ['HTTP 400，error_code=ERR-AMOUNT-MIN'],
  });
  assert.deepEqual(
    check('QA-CASE-110', 'case_intent_unique', caseArtifacts(first, second)),
    [],
  );
});

test('test_too_many_steps_is_reported', () => {
  const testCase = v2Case('TC-1', {
    steps: Array.from({ length: 20 }, (_, index) => `step ${index}`),
  });
  const errors = check(
    'QA-CASE-111',
    'case_conciseness',
    caseArtifacts(testCase),
    { max_steps: 15 },
  );
  assert.ok(errors.some((error) => error.includes('TC-1')));
});

test('test_nine_criteria_self_check_required', () => {
  const testCase = v2Case('TC-1', {
    quality_self_check: { correctness: { status: 'pass' } },
  });
  const errors = check(
    'QA-CASE-112',
    'nine_criteria_self_check',
    caseArtifacts(testCase),
  );
  assert.ok(errors.some((error) => error.includes('TC-1')));
  assert.deepEqual(
    check('QA-CASE-112', 'nine_criteria_self_check', caseArtifacts(v2Case())),
    [],
  );
});

test('test_obligation_traceability_rejects_unknown_id', () => {
  const ledger = {
    coverage_obligation_ir: {
      obligations: [{ obligation_id: 'COB-1', status: 'covered' }],
    },
  };
  const testCase = v2Case('TC-1', { coverage_obligation_ids: ['COB-404'] });
  const data = { ...caseArtifacts(testCase), ...ledger };
  const errors = check('QA-TRACE-101', 'obligation_traceability', data);
  assert.ok(errors.some((error) => error.includes('COB-404')));
});

test('test_risk_traceability_requires_obligation_ids', () => {
  const data = caseArtifacts(v2Case());
  data['risk_ir'] = {
    schema_version: '2.0',
    risks: [
      {
        id: 'RISK-1',
        description: 'd',
        category: 'c',
        level: 'HIGH',
        affected_requirements: ['REQ-ORDER-001'],
        mitigation: 'm',
      },
    ],
  };
  const errors = check('QA-TRACE-102', 'risk_traceability', data);
  assert.ok(errors.some((error) => error.includes('RISK-1')));
});

test('test_coverage_evidence_needs_source_refs', () => {
  const testCase = v2Case('TC-1', {
    coverage_evidence: [{ obligation_id: 'COB-1' }],
  });
  const errors = check(
    'QA-TRACE-103',
    'coverage_evidence_source_refs',
    caseArtifacts(testCase),
  );
  assert.ok(errors.some((error) => error.includes('COB-1')));
});

test('test_explicit_v1_version_skips_v2_only_validators', () => {
  const data = {
    test_case_ir: {
      schema_version: '1.0',
      test_cases: [
        { case_id: 'TC-1', steps: ['合适'], test_data: [] },
      ],
    },
  };
  for (const validation of [
    'iso29119_fields_present',
    'objective_traceable',
    'environment_present',
    'postconditions_present',
    'pass_fail_criteria_present',
    'nine_criteria_self_check',
    'obligation_traceability',
    'risk_traceability',
    'coverage_evidence_source_refs',
  ]) {
    assert.deepEqual(check('QA-X', validation, data), [], validation);
  }
});

test('test_legacy_profile_skips_v2_only_but_keeps_v1_checks', () => {
  const data = {
    coverage_profile: 'legacy',
    test_case_ir: {
      test_cases: [
        {
          case_id: 'TC-1',
          steps: ['输入合适的金额'],
          test_data: [{ note: 'valid data' }],
        },
      ],
    },
  };
  assert.deepEqual(check('QA-CASE-101', 'iso29119_fields_present', data), []);
  assert.ok(check('QA-CASE-103', 'precision_no_vague_terms', data).length > 0);
});

test('test_missing_schema_version_is_treated_as_legacy', () => {
  const data = {
    test_case_ir: {
      test_cases: [{ case_id: 'TC-1', steps: ['提交订单'] }],
    },
  };
  for (const validation of [
    'iso29119_fields_present',
    'objective_traceable',
    'environment_present',
    'postconditions_present',
    'pass_fail_criteria_present',
    'case_intent_unique',
    'nine_criteria_self_check',
    'obligation_traceability',
    'risk_traceability',
    'coverage_evidence_source_refs',
  ]) {
    assert.deepEqual(check('QA-X', validation, data), [], validation);
  }
  // v1 兼容规则仍然执行。
  const vague = {
    test_case_ir: {
      test_cases: [{ case_id: 'TC-1', steps: ['输入合适的金额'] }],
    },
  };
  assert.ok(check('QA-CASE-103', 'precision_no_vague_terms', vague).length > 0);
});

test('test_enabled_mandatory_rule_passes_scan', async (t) => {
  const tmp = await tempDir(t);
  const root = tmp.path;
  await mkdir(join(root, 'global'), { recursive: true });
  await writeFile(
    join(root, 'global', 'QA-1.yaml'),
    yamlStringify({
      id: 'QA-1',
      name: 'X',
      scope: 'global',
      type: 'mandatory',
      instruction: ['x'],
      enabled: true,
    }),
    'utf8',
  );
  assert.deepEqual(
    check('QA-GOV-001', 'mandatory_rule_not_disabled', {}, {
      rules_root: root,
    }),
    [],
  );
});

test('test_complete_waiver_passes_structural_governance', () => {
  const data = waiverArtifacts(waiver());
  for (const validation of [
    'waiver_signature_valid',
    'waiver_requires_residual_owner',
    'waiver_requires_compensating_verification',
    'critical_waiver_two_approvers',
    'waiver_not_expired',
    'waiver_digest_matches',
    'waiver_separation_of_duties',
  ]) {
    assert.deepEqual(check('QA-GOV-X', validation, data), [], validation);
  }
});

test('test_waiver_residual_owner_required', () => {
  const errors = check(
    'QA-GOV-004',
    'waiver_requires_residual_owner',
    waiverArtifacts(waiver({ residual_risk_owner: '' })),
  );
  assert.ok(errors.some((error) => error.includes('WVR-1')));
});

test('test_waiver_compensating_verification_required', () => {
  const errors = check(
    'QA-GOV-005',
    'waiver_requires_compensating_verification',
    waiverArtifacts(waiver({ compensating_verification: [] })),
  );
  assert.ok(errors.some((error) => error.includes('WVR-1')));
});

test('test_critical_waiver_accepts_two_distinct_approvers', () => {
  assert.deepEqual(
    check(
      'QA-GOV-006',
      'critical_waiver_two_approvers',
      waiverArtifacts(
        waiver({
          risk_level: 'CRITICAL',
          approved_by: ['qa@example.com', 'release@example.com'],
        }),
      ),
    ),
    [],
  );
});

test('test_expired_waiver_blocks', () => {
  const errors = check(
    'QA-GOV-007',
    'waiver_not_expired',
    waiverArtifacts(waiver({ expires_at: '2020-01-01T00:00:00Z' })),
    { now: '2026-12-04T00:00:00Z' },
  );
  assert.ok(errors.some((error) => error.includes('WVR-1')));
});

test('test_waiver_digest_presence', () => {
  const errors = check(
    'QA-GOV-008',
    'waiver_digest_matches',
    waiverArtifacts(waiver({ ledger_digest: '' })),
  );
  assert.ok(errors.some((error) => error.includes('WVR-1')));
});

test('test_waiver_separation_of_duties', () => {
  const errors = check(
    'QA-GOV-009',
    'waiver_separation_of_duties',
    waiverArtifacts(
      waiver({
        residual_risk_owner: 'qa-lead@example.com',
        approved_by: ['qa-lead@example.com'],
      }),
    ),
  );
  assert.ok(errors.some((error) => error.includes('WVR-1')));
});

test('test_waiver_signature_required', () => {
  const errors = check(
    'QA-GOV-002',
    'waiver_signature_valid',
    waiverArtifacts(waiver({ signature: '' })),
  );
  assert.ok(errors.some((error) => error.includes('WVR-1')));
});

test('test_waiver_signature_must_be_hmac_sha256', () => {
  const errors = check(
    'QA-GOV-002',
    'waiver_signature_valid',
    waiverArtifacts(waiver({ signature: 'signed-by-human' })),
  );
  assert.ok(errors.some((error) => error.includes('WVR-1')));
  assert.deepEqual(
    check(
      'QA-GOV-002',
      'waiver_signature_valid',
      waiverArtifacts(waiver({ signature: 'hmac-sha256:deadbeef' })),
    ),
    [],
  );
});

test('test_schema_profile_must_match', () => {
  let data = {
    coverage_profile: 'obligation-v1',
    test_case_ir: { schema_version: '1.0', test_cases: [] },
  };
  assert.ok(check('QA-GOV-003', 'schema_version_profile', data).length > 0);
  data = {
    coverage_profile: 'legacy',
    test_case_ir: { schema_version: '2.0', test_cases: [] },
  };
  assert.ok(check('QA-GOV-003', 'schema_version_profile', data).length > 0);
});

test('test_schema_profile_allows_migration_pending_with_ledger', () => {
  const data = {
    coverage_profile: 'obligation-v1',
    test_case_ir: { schema_version: '1.0', test_cases: [] },
    coverage_obligation_ir: { obligations: [] },
  };
  assert.deepEqual(check('QA-GOV-003', 'schema_version_profile', data), []);
});

test('test_schema_profile_blocks_v2_without_ledger', () => {
  const data = {
    coverage_profile: 'obligation-v1',
    test_case_ir: { schema_version: '2.0', test_cases: [] },
  };
  const errors = check('QA-GOV-003', 'schema_version_profile', data);
  assert.ok(
    errors.some((error) => error.includes('coverage_obligation_ir')),
    errors.join('\n'),
  );
});

test('test_schema_profile_blocks_unknown_profile', () => {
  const data = {
    coverage_profile: 'obligation-v2',
    test_case_ir: { schema_version: '1.0', test_cases: [] },
  };
  const errors = check('QA-GOV-003', 'schema_version_profile', data);
  assert.ok(
    errors.some((error) => error.includes('未知 coverage_profile')),
    errors.join('\n'),
  );
});

test('test_obligation_profile_runs_v2_quality_rules_on_schema_1', () => {
  const data = {
    coverage_profile: 'obligation-v1',
    test_case_ir: {
      schema_version: '1.0',
      test_cases: [{ case_id: 'TC-1', steps: ['提交订单'] }],
    },
  };
  const errors = check('QA-CASE-101', 'iso29119_fields_present', data);
  assert.ok(errors.length > 0);
  assert.ok(errors.some((error) => error.includes('ISO 29119-3')));
});

test('test_validator_dispatch_table_covers_all_quality_names', () => {
  const expected = new Set([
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
    'case_conciseness',
    'nine_criteria_self_check',
    'obligation_traceability',
    'risk_traceability',
    'coverage_evidence_source_refs',
    'mandatory_rule_not_disabled',
    'waiver_signature_valid',
    'schema_version_profile',
    'waiver_requires_residual_owner',
    'waiver_requires_compensating_verification',
    'critical_waiver_two_approvers',
    'waiver_not_expired',
    'waiver_digest_matches',
    'waiver_separation_of_duties',
  ]);
  for (const name of expected) {
    assert.ok(VALIDATORS[name] !== undefined, name);
  }
});

test('test_all_quality_rule_files_are_valid_and_registered', () => {
  const rules = loadRules(repoPath('rules', 'global'));
  const byId = new Map<any, Obj>();
  for (const item of rules) byId.set(item['id'], item);
  const expectedIds = [
    ...Array.from({ length: 12 }, (_, index) => `QA-CASE-${101 + index}`),
    ...Array.from({ length: 3 }, (_, index) => `QA-TRACE-${101 + index}`),
    ...Array.from({ length: 9 }, (_, index) => `QA-GOV-${String(index + 1).padStart(3, '0')}`),
  ];
  for (const ruleId of expectedIds) {
    const item = byId.get(ruleId);
    assert.ok(item !== undefined, ruleId);
    assert.equal(item['scope'], 'global');
    const expectedType = ruleId === 'QA-CASE-111' ? 'default' : 'mandatory';
    assert.equal(item['type'], expectedType, ruleId);
    assert.ok(
      Boolean(item['condition']) || ruleId.startsWith('QA-GOV-00'),
      ruleId,
    );
    assert.ok(item['instruction'], ruleId);
    assert.ok(item['validation'], ruleId);
    assert.ok(item['severity'], ruleId);
    assert.equal(item['enabled'], true, ruleId);
    for (const name of item['validation']) {
      assert.ok(VALIDATORS[name] !== undefined, `${ruleId}: ${name}`);
    }
  }
  assert.deepEqual(validateRules(rules), []);
});

test('test_reference_passes_selected_mandatory_rules', () => {
  const runDir = repoPath(
    'evaluation',
    'golden-dataset',
    'reference',
    'ORD-001-V2',
  );
  const artifacts = loadRunArtifacts(runDir) as Obj;
  artifacts['run'] = loadJson(join(runDir, 'run.json'));
  const expected: Record<string, string> = {
    'QA-TRACE-103': 'coverage_evidence_source_refs',
    'QA-CASE-106': 'preconditions_sufficient',
    'QA-COV-116': 'coverage_targets_declared',
    'QA-CASE-105': 'test_data_specific',
  };
  for (const [ruleId, validation] of Object.entries(expected)) {
    const errors = checkRuleCompliance(
      { id: ruleId, validation: [validation] },
      artifacts,
    );
    assert.deepEqual(errors, [], ruleId);
  }
});

test('test_null_test_data_is_specific', () => {
  const testCase = v2Case('TC-1', { test_data: [{ amount: null }] });
  const errors = checkRuleCompliance(
    rule('QA-CASE-105', ['test_data_specific']),
    caseArtifacts(testCase),
  );
  assert.deepEqual(errors, []);
});
