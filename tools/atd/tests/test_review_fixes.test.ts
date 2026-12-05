import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { checkGate } from '../gate.js';
import { build_traceability } from '../traceability.js';
import { validateArtifact } from '../validate.js';
import { repoPath, runCli, tempDir } from './helpers.js';

const SCHEMAS = repoPath('schemas');
const HASH = 'sha256:' + 'b'.repeat(64);

type Obj = Record<string, any>;

function envelope(artifactId: string, artifactType: string): Obj {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1@v1#1' }],
    created_by: 'test',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: HASH,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
  };
}

/** 从 test_full_pipeline.full_artifacts 内联的完整夹具。 */
function fullArtifacts(): Obj {
  const source = [{ document: 'PRD-1@v1#1' }];
  const requirementIr = {
    ...envelope('REQ-IR-1', 'requirement_ir'),
    requirements: [
      {
        id: 'REQ-1',
        title: 'Minimum order amount',
        description: 'Orders below 200 are rejected.',
        type: 'functional',
        priority: 'P0',
        acceptance_criteria: ['199.99 rejected', '200 accepted'],
        source_refs: source,
        trust_level: 'explicit_requirement',
        confidence: 1.0,
        status: 'active',
        roles: ['normal_user'],
        boundaries: [{ field: 'amount', min: 200 }],
      },
      {
        id: 'REQ-2',
        title: 'Cancel before payment',
        description: 'Users can cancel before payment.',
        type: 'functional',
        priority: 'P1',
        acceptance_criteria: ['cancel before payment succeeds'],
        source_refs: source,
        trust_level: 'explicit_requirement',
        confidence: 1.0,
        status: 'active',
        pending_info: ['取消前置条件（支付前窗口）未在来源中结构化'],
      },
    ],
  };
  const businessRuleIr = {
    ...envelope('BR-IR-1', 'business_rule_ir'),
    rules: [
      {
        id: 'BR-1',
        content: 'Normal users must pay at least 200.',
        requirement_ids: ['REQ-1'],
        source_refs: source,
        confidence: 1.0,
        status: 'active',
      },
    ],
  };
  const qualityReport = {
    ...envelope('RQR-1', 'requirement_quality_report'),
    report_id: 'RQR-1',
    requirement_artifact: 'REQ-IR-1',
    completeness: { requirements: 2 },
    ambiguities: [],
    conflicts: [],
    blocking_items: [],
  };
  const conflictIr = { ...envelope('CF-IR-1', 'conflict_ir'), conflicts: [] };
  const experienceContext = {
    ...envelope('EXP-CTX-1', 'experience_context'),
    experiences: [
      {
        id: 'EXP-1',
        content: 'Historical amount boundary defect',
        source: 'defect-history',
        applicability: 'amount boundaries',
        confidence: 0.8,
        reuse_policy: 'pattern_only',
      },
    ],
  };
  const strategyIr = {
    ...envelope('STR-IR-1', 'strategy_ir'),
    strategy_id: 'STR-1',
    scope: { in_scope: ['order'], out_of_scope: [] },
    objectives: ['verify amount and cancellation'],
    risk_level: 'HIGH',
    test_dimensions: ['functional', 'boundary'],
    methods: [
      {
        name: 'boundary-value',
        rationale: 'numeric minimum 200',
        risks_covered: ['REQ-1'],
      },
    ],
    coverage_targets: { requirements: '100%' },
    key_scenarios: ['amount at 199.99 and 200'],
    inapplicable_methods: [],
    pending_items: [],
  };
  const testModelIr = {
    ...envelope('TM-IR-1', 'test_model_ir'),
    models: [
      {
        id: 'TM-1',
        type: 'state_transition',
        description: 'order lifecycle',
        states: ['created', 'paid', 'cancelled'],
        transitions: [
          { from: 'created', to: 'cancelled', event: 'cancel' },
        ],
      },
    ],
  };
  const testPointIr = {
    ...envelope('TP-IR-1', 'test_point_ir'),
    test_points: [
      {
        id: 'TP-1',
        title: 'amount boundary',
        module: 'order',
        category: 'boundary',
        requirement_ids: ['REQ-1'],
        source_refs: source,
        status: 'active',
      },
      {
        id: 'TP-2',
        title: 'normal user permission',
        module: 'order',
        category: 'permission',
        requirement_ids: ['REQ-1'],
        source_refs: source,
        status: 'active',
      },
      {
        id: 'TP-3',
        title: 'cancel before payment',
        module: 'order',
        category: 'positive',
        requirement_ids: ['REQ-2'],
        source_refs: source,
        status: 'active',
      },
    ],
  };
  const testCaseIr = {
    ...envelope('TC-IR-1', 'test_case_ir'),
    test_cases: [
      {
        case_id: 'TC-1',
        title: '199.99 is rejected',
        module: 'order',
        priority: 'P0',
        test_type: 'boundary',
        design_method: 'boundary-value',
        preconditions: ['normal user is logged in'],
        test_data: [{ amount: 199.99 }],
        steps: ['submit the order'],
        expected_results: ['order is rejected'],
        requirement_ids: ['REQ-1'],
        test_point_ids: ['TP-1'],
        source_refs: source,
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
      {
        case_id: 'TC-2',
        title: '200 is accepted',
        module: 'order',
        priority: 'P0',
        test_type: 'boundary',
        design_method: 'boundary-value',
        preconditions: ['normal user is logged in'],
        test_data: [{ amount: 200 }],
        steps: ['submit the order'],
        expected_results: ['order is accepted'],
        requirement_ids: ['REQ-1'],
        test_point_ids: ['TP-1'],
        source_refs: source,
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
      {
        case_id: 'TC-3',
        title: 'permission denied for another role',
        module: 'order',
        priority: 'P1',
        test_type: 'permission',
        design_method: 'equivalence-partitioning',
        preconditions: ['a role without permission is logged in'],
        test_data: [{ role: 'guest' }],
        steps: ['attempt to submit the order'],
        expected_results: ['submission is rejected'],
        requirement_ids: ['REQ-1'],
        test_point_ids: ['TP-2'],
        source_refs: source,
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
      {
        case_id: 'TC-4',
        title: 'cancel before payment',
        module: 'order',
        priority: 'P1',
        test_type: 'functional',
        design_method: 'scenario',
        preconditions: ['an unpaid order exists'],
        test_data: [{ order_id: 'O-1' }],
        steps: ['cancel the order'],
        expected_results: ['order status becomes cancelled'],
        requirement_ids: ['REQ-2'],
        test_point_ids: ['TP-3'],
        source_refs: source,
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
    ],
  };
  const riskIr = {
    ...envelope('RISK-IR-1', 'risk_ir'),
    risks: [
      {
        id: 'RISK-1',
        description: 'Cancellation race with payment',
        category: 'concurrency',
        level: 'MEDIUM',
        affected_requirements: ['REQ-2'],
        mitigation: 'add a concurrency review',
      },
    ],
  };
  const reviewReport = {
    ...envelope('REV-1', 'review_report'),
    review_id: 'REV-1',
    gate: 'G4',
    target_artifacts: ['TC-IR-1'],
    score: 95,
    verdict: 'pass',
    findings: [],
    blockers: [],
    status: 'draft',
    review_status: 'complete',
  };
  return {
    requirement_ir: requirementIr,
    business_rule_ir: businessRuleIr,
    requirement_quality_report: qualityReport,
    conflict_ir: conflictIr,
    experience_context: experienceContext,
    strategy_ir: strategyIr,
    test_model_ir: testModelIr,
    test_point_ir: testPointIr,
    test_case_ir: testCaseIr,
    risk_ir: riskIr,
    review_report: reviewReport,
  };
}

function g4Artifacts(
  verdict = 'pass',
  reviewStatus = 'complete',
  blockers: string[] | null = null,
  includeReview = true,
): Obj {
  const artifacts: Obj = {
    requirement_ir: {
      requirements: [{ id: 'REQ-1', priority: 'P0' }],
    },
    test_point_ir: {
      test_points: [{ id: 'TP-1', requirement_ids: ['REQ-1'] }],
    },
    test_case_ir: {
      test_cases: [
        {
          case_id: 'TC-1',
          test_point_ids: ['TP-1'],
          requirement_ids: ['REQ-1'],
          expected_results: ['accepted'],
          source_refs: [{ document: 'PRD-1#1' }],
          preconditions: ['user is logged in'],
          test_data: [{ amount: 200 }],
          steps: ['submit the order'],
        },
      ],
    },
  };
  if (includeReview) {
    artifacts['review_report'] = {
      verdict,
      review_status: reviewStatus,
      blockers: blockers ?? [],
      score: 95,
    };
  }
  return artifacts;
}

test('test_g1_rejects_missing_requirement_ir', () => {
  const result = checkGate('G1', {});
  assert.equal(result['status'], 'fail');
});

test('test_g1_rejects_empty_requirements', () => {
  const result = checkGate('G1', { requirement_ir: { requirements: [] } });
  assert.equal(result['status'], 'fail');
});

test('test_g3_rejects_missing_test_points', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [{ id: 'REQ-1', description: 'no special dimensions' }],
    },
  };
  const result = checkGate('G3', artifacts);
  assert.equal(result['status'], 'fail');
});

test('test_g3_rejects_empty_test_points', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [{ id: 'REQ-1', description: 'no special dimensions' }],
    },
    test_point_ir: { test_points: [] },
  };
  const result = checkGate('G3', artifacts);
  assert.equal(result['status'], 'fail');
});

test('test_g4_rejects_empty_cases', () => {
  const artifacts = g4Artifacts();
  artifacts['test_case_ir'] = { test_cases: [] };
  const result = checkGate('G4', artifacts);
  assert.equal(result['status'], 'fail');
});

test('test_g5_rejects_empty_run', () => {
  const result = checkGate('G5', {
    review_report: {
      verdict: 'pass',
      review_status: 'complete',
      blockers: [],
    },
  });
  assert.equal(result['status'], 'fail');
});

test('test_g4_passes_with_pass_verdict', () => {
  assert.equal(checkGate('G4', g4Artifacts())['status'], 'pass');
});

test('test_g4_fails_on_repair_verdict', () => {
  const result = checkGate('G4', g4Artifacts('repair'));
  assert.equal(result['status'], 'fail');
});

test('test_g4_fails_on_fail_verdict', () => {
  const result = checkGate('G4', g4Artifacts('fail'));
  assert.equal(result['status'], 'fail');
});

test('test_g4_fails_without_review_report', () => {
  const result = checkGate('G4', g4Artifacts('pass', 'complete', null, false));
  assert.equal(result['status'], 'fail');
});

test('test_g4_fails_when_review_not_complete', () => {
  const result = checkGate('G4', g4Artifacts('pass', 'draft'));
  assert.equal(result['status'], 'fail');
});

test('test_schema_rejects_empty_execution_fields', () => {
  const data = {
    artifact_id: 'TC-IR-1',
    artifact_type: 'test_case_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1#1' }],
    created_by: 'test',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: 'sha256:' + 'c'.repeat(64),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    test_cases: [
      {
        case_id: 'TC-1',
        title: 'empty case',
        module: 'order',
        priority: 'P0',
        test_type: 'functional',
        design_method: 'scenario',
        preconditions: [],
        test_data: [],
        steps: [],
        expected_results: [],
        requirement_ids: [],
        test_point_ids: ['TP-1'],
        source_refs: [{ document: 'PRD-1#1' }],
        version: 1,
        change_status: 'NEW',
        status: 'draft',
      },
    ],
  };
  const errors = validateArtifact(
    data,
    join(SCHEMAS, 'test-case-ir.schema.json'),
    SCHEMAS,
  );
  assert.ok(errors.length > 0);
});

test('test_g4_blocks_empty_execution_fields', () => {
  const artifacts = g4Artifacts();
  const testCase = artifacts['test_case_ir']['test_cases'][0] as Obj;
  testCase['preconditions'] = [];
  testCase['test_data'] = [];
  testCase['steps'] = [];
  const result = checkGate('G4', artifacts);
  assert.equal(result['status'], 'fail');
  const joined = (result['blockers'] as string[]).join(' ');
  assert.ok(joined.includes('preconditions'));
  assert.ok(joined.includes('test_data'));
  assert.ok(joined.includes('steps'));
});

test('test_malformed_json_is_an_actionable_error', async (t) => {
  const tmp = await tempDir(t);
  const bad = join(tmp.path, 'bad.json');
  await writeFile(bad, '{not json', 'utf8');
  const result = await runCli(['validate', '--artifact', bad]);
  assert.notEqual(result.status, 0);
  const output = result.stdout + result.stderr;
  assert.ok(!output.includes('Traceback'));
  assert.ok(output.includes('JSON 无效'));
});

test('test_g5_blocks_low_review_score', () => {
  const artifacts = fullArtifacts();
  artifacts['review_report']['score'] = 80;
  const result = checkGate('G5', artifacts);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) => blocker.includes('分数')),
  );
});

test('test_g4_blocks_low_review_score', () => {
  const artifacts = g4Artifacts();
  artifacts['review_report']['score'] = 10;
  const result = checkGate('G4', artifacts);
  assert.equal(result['status'], 'fail');
});

test('test_g4_blocks_critical_finding', () => {
  const artifacts = g4Artifacts();
  artifacts['review_report']['findings'] = [
    {
      finding_id: 'F-1',
      severity: 'critical',
      type: 'coverage',
      message: 'missing case',
      evidence_refs: ['TC-1'],
      suggestion: 'add case',
    },
  ];
  const result = checkGate('G4', artifacts);
  assert.equal(result['status'], 'fail');
});

test('test_traceability_and_gate_are_deterministic', () => {
  const artifacts = fullArtifacts();
  const firstTrace = build_traceability(artifacts);
  const secondTrace = build_traceability(artifacts);
  assert.deepEqual(firstTrace, secondTrace);
  assert.deepEqual(checkGate('G1', artifacts), checkGate('G1', artifacts));
});
