import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { test } from 'node:test';

import { schemaForArtifact, validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const SCHEMAS = repoPath('schemas');
const HASH = 'sha256:' + 'a'.repeat(64);

function envelope(artifactType: string, schemaVersion = '2.0'): any {
  return {
    artifact_id: 'X-1', artifact_type: artifactType,
    schema_version: schemaVersion, project_id: 'P1', task_id: 'T1',
    source_refs: [{ document: 'PRD-1' }], created_by: 'test',
    created_at: '2026-12-04T10:00:00Z', version: 1,
    content_hash: HASH, status: 'draft', quality_status: 'pending',
  };
}

function base_case(): any {
  return {
    case_id: 'TC-1', title: 't', module: 'm', priority: 'P0',
    test_type: 'functional', design_method: 'boundary-value',
    preconditions: ['p'], test_data: [{ amount: 1 }],
    steps: ['s'], expected_results: ['e'],
    requirement_ids: ['REQ-1'], test_point_ids: ['TP-1'],
    source_refs: [{ document: 'PRD-1' }], version: 1,
    change_status: 'NEW', status: 'draft',
  };
}

function v2_case_fields(): any {
  return {
    objective: '验证金额低于最小值时订单被拒绝',
    postconditions: ['订单未创建'],
    environment: ['API v1'],
    pass_fail_criteria: ['HTTP 400'],
    coverage_obligation_ids: ['COB-BND-3f9a1c2e'],
    coverage_evidence: [{
      obligation_id: 'COB-BND-3f9a1c2e',
      boundary_field: 'amount',
      boundary_value: 0,
      expected_outcome: 'HTTP 400 + ERR-AMOUNT-MIN',
    }],
    quality_self_check: {},
  };
}

function base_point(): any {
  return {
    id: 'TP-1', title: 't', module: 'm', category: 'boundary',
    requirement_ids: ['REQ-1'],
    source_refs: [{ document: 'PRD-1' }], status: 'draft',
  };
}

function waiver_fields(): any {
  return {
    waiver_id: 'WVR-2026-0012',
    obligation_id: 'COB-EXC-TIMEOUT-7c1d',
    risk_level: 'HIGH',
    reason_code: 'environment_unavailable',
    rationale: '测试环境无法模拟银行侧超时',
    residual_risk: '首次真实超时时可能暴露错误提示',
    residual_risk_owner: 'payments-oncall@example.com',
    compensating_verification: [{
      type: 'contract_test',
      description: '银行超时响应映射契约测试',
      evidence_ref: 'TC-CONTRACT-BANK-014',
    }],
    remediation_plan: {
      description: '预发环境接入故障注入并补真实超时用例',
      target_date: '2027-01-15',
    },
    approved_by: ['qa-lead@example.com'],
    approved_at: '2026-12-04T10:00:00Z',
    expires_at: '2027-01-03T10:00:00Z',
    ledger_digest: HASH,
    signature: 'hmac-sha256:' + 'b'.repeat(64),
  };
}

function validate(data: any, schemaName: string): string[] {
  return validateArtifact(data, repoPath('schemas', schemaName), SCHEMAS);
}

test('v2 case requires iso fields', () => {
  const data = { ...envelope('test_case_ir'), test_cases: [base_case()] };
  const errors = validate(data, 'test-case-ir.schema.json');
  assert.equal(errors.some((e) => e.includes('objective')), true);
});

test('v1 case remains valid', () => {
  const data = { ...envelope('test_case_ir', '1.0'), test_cases: [base_case()] };
  assert.deepEqual(validate(data, 'test-case-ir.schema.json'), []);
});

test('v2 case with iso fields valid', () => {
  const testCase = { ...base_case(), ...v2_case_fields() };
  const data = { ...envelope('test_case_ir'), test_cases: [testCase] };
  assert.deepEqual(validate(data, 'test-case-ir.schema.json'), []);
});

test('v2 case coverage evidence requires obligation id', () => {
  const testCase = { ...base_case(), ...v2_case_fields() };
  testCase['coverage_evidence'] = [{ boundary_value: 0 }];
  const data = { ...envelope('test_case_ir'), test_cases: [testCase] };
  const errors = validate(data, 'test-case-ir.schema.json');
  assert.equal(errors.some((e) => e.includes('obligation_id')), true);
});

test('v2 point requires coverage fields', () => {
  const data = { ...envelope('test_point_ir'), test_points: [base_point()] };
  const errors = validate(data, 'test-point-ir.schema.json');
  assert.equal(errors.some((e) => e.includes('coverage_obligation_ids')), true);
  assert.equal(errors.some((e) => e.includes('coverage_evidence')), true);
});

test('v1 point remains valid', () => {
  const data = {
    ...envelope('test_point_ir', '1.0'),
    test_points: [base_point()],
  };
  assert.deepEqual(validate(data, 'test-point-ir.schema.json'), []);
});

test('v2 point with coverage fields valid', () => {
  const point = {
    ...base_point(),
    coverage_obligation_ids: ['COB-1'],
    coverage_evidence: [{ obligation_id: 'COB-1' }],
  };
  const data = { ...envelope('test_point_ir'), test_points: [point] };
  assert.deepEqual(validate(data, 'test-point-ir.schema.json'), []);
});

test('v2 risk requires obligation ids', () => {
  const risk = {
    id: 'RISK-1', description: 'd', category: 'c',
    level: 'HIGH', affected_requirements: ['REQ-1'],
    mitigation: 'm',
  };
  const data = { ...envelope('risk_ir'), risks: [risk] };
  const errors = validate(data, 'risk-ir.schema.json');
  assert.equal(errors.some((e) => e.includes('obligation_ids')), true);
});

test('v1 risk remains valid', () => {
  const risk = {
    id: 'RISK-1', description: 'd', category: 'c',
    level: 'HIGH', affected_requirements: ['REQ-1'],
    mitigation: 'm',
  };
  const data = { ...envelope('risk_ir', '1.0'), risks: [risk] };
  assert.deepEqual(validate(data, 'risk-ir.schema.json'), []);
});

test('v2 risk with obligation ids valid', () => {
  const risk = {
    id: 'RISK-1', description: 'd', category: 'c',
    level: 'HIGH', affected_requirements: ['REQ-1'],
    mitigation: 'm', obligation_ids: ['COB-1'],
  };
  const data = { ...envelope('risk_ir'), risks: [risk] };
  assert.deepEqual(validate(data, 'risk-ir.schema.json'), []);
});

test('disposition and review obligations schemas', () => {
  const disposition = {
    ...envelope('coverage_disposition_ir', '1.0'),
    dispositions: [{
      obligation_id: 'COB-1',
      requested_disposition: 'pending',
      rationale: 'missing timeout',
      question: 'what timeout?',
    }],
  };
  assert.deepEqual(
    validate(disposition, 'coverage-disposition-ir.schema.json'), [],
  );
});

test('pending disposition requires question', () => {
  const disposition = {
    ...envelope('coverage_disposition_ir', '1.0'),
    dispositions: [{
      obligation_id: 'COB-1',
      requested_disposition: 'pending',
      rationale: 'missing timeout',
    }],
  };
  const errors = validate(disposition, 'coverage-disposition-ir.schema.json');
  assert.equal(errors.some((e) => e.includes('question')), true);
});

test('not applicable disposition needs no question', () => {
  const disposition = {
    ...envelope('coverage_disposition_ir', '1.0'),
    dispositions: [{
      obligation_id: 'COB-1',
      requested_disposition: 'not_applicable',
      rationale: 'no such field',
    }],
  };
  assert.deepEqual(
    validate(disposition, 'coverage-disposition-ir.schema.json'), [],
  );
});

test('review obligations schema', () => {
  const data = {
    ...envelope('review_obligations', '1.0'),
    obligations: [{
      obligation_id: 'COB-REV-1',
      family: 'boundary',
      coverage_item: 'min_outside',
      target: { type: 'requirement', id: 'REQ-1', field: 'amount' },
      required_evidence: [
        { field: 'boundary_value', match: 'equals' },
      ],
      source_refs: [{ document: 'PRD-1', section: '3.2' }],
      rationale: '评审员独立推导的最小值外侧边界',
    }],
  };
  assert.deepEqual(validate(data, 'review-obligations.schema.json'), []);
});

test('review obligation requires rationale', () => {
  const data = {
    ...envelope('review_obligations', '1.0'),
    obligations: [{
      obligation_id: 'COB-REV-1',
      family: 'boundary',
      coverage_item: 'min_outside',
      target: { type: 'requirement', id: 'REQ-1' },
      required_evidence: [{ field: 'boundary_value' }],
      source_refs: [{ document: 'PRD-1' }],
    }],
  };
  const errors = validate(data, 'review-obligations.schema.json');
  assert.equal(errors.some((e) => e.includes('rationale')), true);
});

test('single waiver artifact valid', () => {
  const data = { ...envelope('coverage_waiver', '1.0'), ...waiver_fields() };
  assert.deepEqual(validate(data, 'coverage-waiver.schema.json'), []);
});

test('waiver envelope list valid', () => {
  const data = {
    ...envelope('coverage_waiver', '1.0'),
    waivers: [waiver_fields()],
  };
  assert.deepEqual(validate(data, 'coverage-waiver.schema.json'), []);
});

test('waiver requires residual owner', () => {
  const fields = waiver_fields();
  fields['residual_risk_owner'] = '';
  const data = { ...envelope('coverage_waiver', '1.0'), ...fields };
  const errors = validate(data, 'coverage-waiver.schema.json');
  assert.equal(errors.some((e) => e.includes('residual_risk_owner')), true);
});

test('waiver requires compensating verification', () => {
  const fields = waiver_fields();
  fields['compensating_verification'] = [];
  const data = { ...envelope('coverage_waiver', '1.0'), ...fields };
  const errors = validate(data, 'coverage-waiver.schema.json');
  assert.equal(errors.some((e) => e.includes('compensating_verification')), true);
});

test('waiver compensating verification needs ref or schedule', () => {
  const fields = waiver_fields();
  fields['compensating_verification'] = [{
    type: 'contract_test',
    description: 'no evidence or schedule',
  }];
  const data = { ...envelope('coverage_waiver', '1.0'), ...fields };
  const errors = validate(data, 'coverage-waiver.schema.json');
  assert.equal(errors.some((e) => e.includes('不满足组合约束')), true);
});

test('waiver requires approved by and ledger digest', () => {
  const fields = waiver_fields();
  delete fields['approved_by'];
  delete fields['ledger_digest'];
  const data = { ...envelope('coverage_waiver', '1.0'), ...fields };
  const errors = validate(data, 'coverage-waiver.schema.json');
  assert.equal(errors.some((e) => e.includes('approved_by')), true);
  assert.equal(errors.some((e) => e.includes('ledger_digest')), true);
});

test('new artifact types registered', () => {
  assert.equal(
    basename(schemaForArtifact('coverage_disposition_ir', SCHEMAS)),
    'coverage-disposition-ir.schema.json',
  );
  assert.equal(
    basename(schemaForArtifact('coverage_waiver', SCHEMAS)),
    'coverage-waiver.schema.json',
  );
  assert.equal(
    basename(schemaForArtifact('review_obligations', SCHEMAS)),
    'review-obligations.schema.json',
  );
});
