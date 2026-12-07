import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { check_gate } from '../gate.js';
import { render_document } from '../render.js';
import { build_traceability } from '../traceability.js';
import { validateArtifact } from '../validate.js';

const SCHEMAS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'schemas');
const HASH = 'sha256:' + 'b'.repeat(64);

type Artifact = Record<string, unknown>;

function envelope(artifactId: string, artifactType: string): Artifact {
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

/** 纯数据构造的完整设计产物集合；不导入 CLI。 */
export function full_artifacts(): Record<string, Artifact> {
  const source = [{ document: 'PRD-1@v1#1' }];
  const requirement_ir: Artifact = {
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
  const business_rule_ir: Artifact = {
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
  const quality_report: Artifact = {
    ...envelope('RQR-1', 'requirement_quality_report'),
    report_id: 'RQR-1',
    requirement_artifact: 'REQ-IR-1',
    completeness: { requirements: 2 },
    ambiguities: [],
    conflicts: [],
    blocking_items: [],
  };
  const conflict_ir: Artifact = {
    ...envelope('CF-IR-1', 'conflict_ir'),
    conflicts: [],
  };
  const experience_context: Artifact = {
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
  const strategy_ir: Artifact = {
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
  const test_model_ir: Artifact = {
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
  const test_point_ir: Artifact = {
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
  const test_case_ir: Artifact = {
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
  const risk_ir: Artifact = {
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
  const review_report: Artifact = {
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
    requirement_ir,
    business_rule_ir,
    requirement_quality_report: quality_report,
    conflict_ir,
    experience_context,
    strategy_ir,
    test_model_ir,
    test_point_ir,
    test_case_ir,
    risk_ir,
    review_report,
  };
}

/** 产物类型到运行目录文件名的映射。 */
export const FILES: Record<string, string> = {
  requirement_ir: 'requirement-ir.json',
  business_rule_ir: 'business-rule-ir.json',
  requirement_quality_report: 'requirement-quality-report.json',
  conflict_ir: 'conflict-ir.json',
  experience_context: 'experience-context.json',
  strategy_ir: 'strategy-ir.json',
  test_model_ir: 'test-model-ir.json',
  test_point_ir: 'test-point-ir.json',
  test_case_ir: 'test-case-ir.json',
  risk_ir: 'risk-ir.json',
  review_report: 'review-report.json',
};

export const SCHEMA_FILES: Record<string, string> = {
  requirement_ir: 'requirement-ir.schema.json',
  business_rule_ir: 'business-rule-ir.schema.json',
  requirement_quality_report: 'requirement-quality-report.schema.json',
  conflict_ir: 'conflict-ir.schema.json',
  experience_context: 'experience-context.schema.json',
  strategy_ir: 'strategy-ir.schema.json',
  test_model_ir: 'test-model-ir.schema.json',
  test_point_ir: 'test-point-ir.schema.json',
  test_case_ir: 'test-case-ir.schema.json',
  risk_ir: 'risk-ir.schema.json',
  review_report: 'review-report.schema.json',
};

// 其他测试会 import 本文件取 full_artifacts()；只在本文件作为 --test 入口时注册用例。
const isTestEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isTestEntrypoint) {
  test('all artifacts validate', () => {
    const artifacts = full_artifacts();
    for (const [artifactType, data] of Object.entries(artifacts)) {
      const errors = validateArtifact(
        data,
        join(SCHEMAS, SCHEMA_FILES[artifactType]),
        SCHEMAS,
      );
      assert.deepEqual(errors, [], artifactType);
    }
  });

  test('traceability is closed', () => {
    const traceability = build_traceability(full_artifacts());
    assert.deepEqual(traceability['coverage']['requirements'], {
      total: 2,
      covered: 2,
    });
    assert.deepEqual(traceability['coverage']['test_points'], {
      total: 3,
      covered: 3,
    });
    assert.deepEqual(traceability['orphans']['test_cases'], []);
    assert.deepEqual(traceability['uncovered_requirements'], []);
  });

  test('all gates pass', () => {
    const artifacts = full_artifacts();
    for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5']) {
      const result = check_gate(gate, artifacts);
      assert.equal(result['status'], 'pass', String(result['blockers']));
    }
  });

  test('document renders all sections', () => {
    const document = render_document(full_artifacts());
    for (const heading of [
      '# 测试设计报告',
      '## 3. 需求',
      '## 5. 测试点',
      '## 6. 测试用例',
      '## 7. 需求覆盖矩阵',
    ]) {
      assert.ok(document.includes(heading), heading);
    }
    assert.ok(document.includes('已覆盖需求：2/2'));
  });

  test('document includes assembly narrative', () => {
    const narrative = {
      strategy_rationale:
        'Boundary value chosen because the amount limit is numeric.',
      risk_summary: 'Cancellation race needs review.',
      coverage_summary: 'All requirements are covered.',
      pending_items: ['VIP limit is pending confirmation.'],
      quality_summary: 'G4 score 95.',
      source_refs: ['REQ-1'],
    };
    const document = render_document(full_artifacts(), narrative);
    assert.ok(document.includes('Boundary value chosen'));
    assert.ok(document.includes('VIP limit is pending confirmation.'));
  });

  test('renderer escapes untrusted text', () => {
    const artifacts = full_artifacts();
    const requirements = artifacts['requirement_ir']['requirements'] as Artifact[];
    requirements[0]['title'] = '<script>alert(1)</script>';
    const document = render_document(artifacts);
    assert.ok(!document.includes('<script>'));
    assert.ok(document.includes('&lt;script&gt;'));
  });
}
