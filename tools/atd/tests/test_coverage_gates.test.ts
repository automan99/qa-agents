import assert from 'node:assert/strict';
import { test } from 'node:test';

import { check_gate } from '../gate.js';
import { sealArtifact } from '../lifecycle.js';
import { create_waiver } from '../waiver.js';

type Obj = Record<string, any>;

const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);

function ts(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');
}

const APPROVED_AT = ts(0);

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function reviewManifest(overrides: Obj = {}): Obj {
  const data: Obj = {
    artifact_type: 'review_input_manifest',
    files: [
      {
        path: 'artifacts/requirement-ir.json',
        artifact_type: 'requirement_ir',
        sha256: 'sha256:' + '1'.repeat(64),
      },
    ],
    allowed: ['requirement_ir'],
    excluded: [],
    excluded_files: [],
    excluded_types: [],
  };
  Object.assign(data, overrides);
  sealArtifact(data);
  return data;
}

function coverageMetricsArtifact(ledgerContentHash: string): Obj {
  const data: Obj = {
    artifact_id: 'CM-1',
    artifact_type: 'coverage_metrics',
    schema_version: '1.0',
    project_id: 'P-1',
    task_id: 'T-1',
    source_refs: [{ artifact: 'coverage-obligation-ir.json' }],
    created_by: 'check-coverage',
    created_at: '2026-12-05T00:00:00Z',
    version: 1,
    status: 'draft',
    quality_status: 'pass',
    lineage: [],
    supersedes: null,
    generated_at: '2026-12-05T00:00:00Z',
    ledger_artifact_id: 'COV-1',
    ledger_content_hash: ledgerContentHash,
    summary: {},
    gaps: [],
    metrics: {
      obligation_total: 1,
      obligation_disposition_completeness: 0.5,
      point_obligation_coverage: 0.5,
      obligation_evidence_coverage: 0.5,
      tuple_coverage: 0.0,
      risk_coverage_weighted: 0.5,
      requirement_coverage: 0.5,
      covered_requirements: 1,
      total_requirements: 1,
      acceptance_criteria_coverage: 1.0,
      by_family: {},
      by_risk_tier: {},
      stale: 0,
    },
  };
  sealArtifact(data);
  return data;
}

function coverageReview(): Obj {
  return {
    levels: {
      L1: { value: 0.5 },
      L2: { value: 0.5 },
      L3: { value: 0.5 },
      L4: { value: 0.0 },
    },
    l2_metrics: {
      obligation_disposition_completeness: { value: 0.5 },
      point_obligation_coverage: { value: 0.5 },
      obligation_evidence_coverage: { value: 0.5 },
    },
  };
}

function artifacts(
  obligationStatus = 'uncovered',
  caseEvidence = true,
): Obj {
  const ledger: Obj = {
    obligations: [
      {
        obligation_id: 'COB-1',
        family: 'boundary',
        coverage_item: 'min',
        risk_level: 'CRITICAL',
        status: obligationStatus,
        required_evidence: [{ field: 'boundary_value', match: 'equals' }],
        expected_values: { boundary_value: 200 },
        covered_by: { test_point_ids: ['TP-1'], test_case_ids: ['TC-1'] },
      },
    ],
    summary: {},
    gaps: [],
  };
  const testCase = {
    case_id: 'TC-1',
    objective: 'o',
    coverage_obligation_ids: ['COB-1'],
    coverage_evidence: caseEvidence
      ? [{ obligation_id: 'COB-1', boundary_value: 200 }]
      : [],
    expected_results: ['ok'],
    preconditions: ['p'],
    test_data: [{ amount: 200 }],
    steps: ['s'],
    requirement_ids: ['REQ-1'],
    test_point_ids: ['TP-1'],
    source_refs: [{ document: 'PRD-1' }],
    postconditions: ['none'],
    environment: ['test'],
    pass_fail_criteria: ['accepted'],
    quality_self_check: {},
    version: 1,
    change_status: 'NEW',
    status: 'draft',
    module: 'order',
    priority: 'P0',
    test_type: 'boundary',
    design_method: 'boundary-value',
  };
  sealArtifact(ledger);
  const data: Obj = {
    coverage_obligation_ir: ledger,
    requirement_ir: { requirements: [{ id: 'REQ-1', priority: 'P0' }] },
    test_point_ir: {
      test_points: [
        {
          id: 'TP-1',
          requirement_ids: ['REQ-1'],
          coverage_obligation_ids: ['COB-1'],
          coverage_evidence: [{ obligation_id: 'COB-1', boundary_value: 200 }],
        },
      ],
    },
    test_case_ir: { test_cases: [testCase] },
    review_report: {
      verdict: 'pass',
      review_status: 'complete',
      blockers: [],
      score: 95,
      coverage_review: coverageReview(),
    },
    coverage_metrics: coverageMetricsArtifact(ledger['content_hash'] as string),
    review_input_manifest: reviewManifest(),
    review_obligations: {
      artifact_type: 'review_obligations',
      obligations: [],
      merged_at: '2026-12-05T00:00:00Z',
      merge_audit: 'review_obligations_merged',
    },
  };
  return data;
}

function reseal(data: Obj): Obj {
  const ledger = data['coverage_obligation_ir'] as Obj;
  sealArtifact(ledger);
  // 台账重封存后同步重算指标产物，保持测试夹具自洽；专门验证“指标过期”的
  // 用例需要绕过此 helper 直接封印台账。
  const metricsArtifact = data['coverage_metrics'];
  if (metricsArtifact && typeof metricsArtifact === 'object') {
    metricsArtifact['ledger_content_hash'] = ledger['content_hash'];
    sealArtifact(metricsArtifact as Obj);
  }
  return data;
}

function sealG5(data: Obj): Obj {
  (data['coverage_obligation_ir'] as Obj)['summary'] = {
    total: 1,
    covered: 1,
  };
  return reseal(data);
}

function waiverRequest(risk = 'HIGH', overrides: Obj = {}): Obj {
  const data: Obj = {
    waiver_id: 'WVR-1',
    obligation_id: 'COB-1',
    risk_level: risk,
    reason_code: 'environment_unavailable',
    rationale: 'no env',
    residual_risk: 'timeout unverified',
    residual_risk_owner: 'owner@example.com',
    compensating_verification: [
      {
        type: 'contract_test',
        description: 'mapping',
        evidence_ref: 'TC-1',
      },
    ],
    remediation_plan: {
      description: 'add env',
      target_date: ts(60),
    },
    approved_by: ['qa@example.com'],
    approved_at: APPROVED_AT,
    expires_at: ts(30),
  };
  Object.assign(data, overrides);
  return data;
}

function criticalRequest(overrides: Obj = {}): Obj {
  return waiverRequest('CRITICAL', {
    approved_by: ['qa@example.com', 'release@example.com'],
    expires_at: ts(14),
    ...overrides,
  });
}

test('g3 blocks uncovered obligation', () => {
  const result = check_gate('G3', artifacts('uncovered'));
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) => blocker.includes('COB-1')),
  );
});

test('g3 accepts point covered', () => {
  const result = check_gate('G3', artifacts('point_covered'));
  assert.equal(result['status'], 'pass', result['blockers']);
});

test('g3 blocks stale obligation', () => {
  assert.equal(check_gate('G3', artifacts('stale'))['status'], 'fail');
});

test('g3 blocks unknown obligation reference', () => {
  const data = artifacts('point_covered');
  data['test_point_ir']['test_points'][0]['coverage_obligation_ids'] = [
    'COB-UNKNOWN',
  ];
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('COB-UNKNOWN'),
    ),
  );
});

test('g3 blocks point evidence mismatch', () => {
  const data = artifacts('point_covered');
  data['test_point_ir']['test_points'][0]['coverage_evidence'][0][
    'boundary_value'
  ] = 999;
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('测试点证据'),
    ),
  );
});

test('g3 enforces declared point target', () => {
  const data = artifacts('point_covered');
  data['coverage_obligation_ir']['obligations'].push({
    obligation_id: 'COB-LOW',
    family: 'requirement',
    coverage_item: 'requirement',
    risk_level: 'LOW',
    status: 'uncovered',
  });
  reseal(data);
  data['strategy_ir'] = {
    coverage_targets: { point_obligation_coverage_min: 1.0 },
  };
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('点级覆盖率'),
    ),
  );
});

test('g3 blocks tampered ledger', () => {
  const data = artifacts('point_covered');
  data['coverage_obligation_ir']['obligations'][0]['status'] = 'covered';
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('封存校验失败'),
    ),
  );
});

test('g4 blocks covered without evidence', () => {
  const result = check_gate('G4', artifacts('covered', false));
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) => blocker.includes('COB-1')),
  );
});

test('g4 accepts covered with evidence', () => {
  const result = check_gate('G4', artifacts('covered', true));
  assert.equal(result['status'], 'pass', result['blockers']);
});

test('g4 blocks pending high risk', () => {
  const data = artifacts('pending');
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  assert.equal(check_gate('G4', data)['status'], 'fail');
});

test('g4 warns medium pending', () => {
  const data = artifacts('pending');
  data['coverage_obligation_ir']['obligations'][0]['risk_level'] = 'MEDIUM';
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  reseal(data);
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'pass', result['blockers']);
  assert.ok(
    (result['warnings'] as string[]).some((warning) => warning.includes('残余风险')),
  );
});

function lowNa(dispositionExtra: Obj = {}): Obj {
  const data = artifacts('not_applicable_proposed');
  data['coverage_obligation_ir']['obligations'][0]['risk_level'] = 'LOW';
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  reseal(data);
  data['coverage_disposition_ir'] = {
    dispositions: [
      {
        obligation_id: 'COB-1',
        requested_disposition: 'not_applicable',
        rationale: 'not used',
        ...dispositionExtra,
      },
    ],
  };
  return data;
}

test('g4 requires confirmation for low na', () => {
  assert.equal(check_gate('G4', lowNa())['status'], 'fail');
  const confirmed = lowNa({ reviewer_confirmed: true });
  assert.equal(
    check_gate('G4', confirmed)['status'],
    'pass',
    check_gate('G4', confirmed)['blockers'],
  );
});

test('g4 rejects falsy confirmation fields', () => {
  for (const extra of [{ confirmed_by: false }, { reviewer: 0 }]) {
    const result = check_gate('G4', lowNa(extra));
    assert.equal(result['status'], 'fail', JSON.stringify(extra));
  }
  const stringConfirm = lowNa({ confirmed_by: 'reviewer@example.com' });
  assert.equal(
    check_gate('G4', stringConfirm)['status'],
    'pass',
    check_gate('G4', stringConfirm)['blockers'],
  );
});

test('g4 accepts high na with verified waiver', () => {
  const data = artifacts('pending');
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  data['coverage_disposition_ir'] = {
    dispositions: [
      {
        obligation_id: 'COB-1',
        requested_disposition: 'pending',
        rationale: 'environment unavailable',
      },
    ],
  };
  const waiver = create_waiver(
    criticalRequest(),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G4', data),
  );
  assert.equal(result['status'], 'pass', result['blockers']);
});

test('g4 blocks unverified waiver', () => {
  const data = artifacts('pending');
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  const waiver = create_waiver(
    criticalRequest(),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: undefined }, () =>
    check_gate('G4', data),
  );
  assert.equal(result['status'], 'fail');
});

test('g4 blocks undispositioned reviewer obligation', () => {
  const data = artifacts('covered');
  data['coverage_obligation_ir']['obligations'].push({
    obligation_id: 'COB-REV-1',
    origin: 'reviewer',
    family: 'boundary',
    coverage_item: 'max',
    target: { type: 'requirement', id: 'REQ-1' },
    risk_level: 'HIGH',
    required_evidence: [],
    source_refs: [{ document: 'review' }],
    status: 'uncovered',
  });
  reseal(data);
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('COB-REV-1'),
    ),
  );
});

test('g4 requires coverage review section', () => {
  const data = artifacts('covered');
  delete data['review_report']['coverage_review'];
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('coverage_review'),
    ),
  );
});

test('g4 blocks coverage review missing levels.L2', () => {
  const data = artifacts('covered');
  delete data['review_report']['coverage_review']['levels']['L2'];
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some(
      (blocker) =>
        blocker.includes('coverage_review') && blocker.includes('L2'),
    ),
    result['blockers'],
  );
});

test('g4 blocks coverage review missing l2 metric', () => {
  const data = artifacts('covered');
  delete data['review_report']['coverage_review']['l2_metrics'][
    'point_obligation_coverage'
  ];
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('point_obligation_coverage'),
    ),
    result['blockers'],
  );
});

test('g4 blocks fabricated l2 evidence coverage', () => {
  const data = artifacts('covered');
  data['review_report']['coverage_review']['l2_metrics'][
    'obligation_evidence_coverage'
  ]['value'] = 0.99;
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some(
      (blocker) =>
        blocker.includes('obligation_evidence_coverage') &&
        blocker.includes('不一致'),
    ),
    result['blockers'],
  );
});

test('g4 accepts not_computed L4 with reason', () => {
  const data = artifacts('covered');
  data['review_report']['coverage_review']['levels']['L4'] = {
    value: null,
    status: 'not_computed',
    reason: 'tuple family not present',
  };
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'pass', result['blockers']);
});

test('g4 blocks not_computed without reason', () => {
  const data = artifacts('covered');
  data['review_report']['coverage_review']['levels']['L4'] = {
    value: null,
    status: 'not_computed',
  };
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some(
      (blocker) => blocker.includes('not_computed') && blocker.includes('reason'),
    ),
    result['blockers'],
  );
});

test('g4 blocks missing coverage metrics artifact', () => {
  const data = artifacts('covered');
  delete data['coverage_metrics'];
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('coverage-metrics.json'),
    ),
    result['blockers'],
  );
});

test('g4 blocks tampered coverage metrics artifact', () => {
  const data = artifacts('covered');
  data['coverage_metrics']['metrics']['requirement_coverage'] = 0.9;
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('封存校验失败'),
    ),
    result['blockers'],
  );
});

test('g4 blocks stale coverage metrics for current ledger', () => {
  const data = artifacts('covered');
  // 模拟台账被重新封存（例如合并第一遍评审员义务）但未重跑 check-coverage：
  // 直接改用例夹具的台账哈希，不动 coverage_metrics。
  data['coverage_obligation_ir']['summary'] = { merged_reviewer: 1 };
  sealArtifact(data['coverage_obligation_ir']);
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('ledger_content_hash'),
    ),
    result['blockers'],
  );
});

test('g4 requires review input manifest', () => {
  const data = artifacts('covered');
  delete data['review_input_manifest'];
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('review-input-manifest'),
    ),
  );
});

test('g4 blocks manifest with excluded artifact', () => {
  const data = artifacts('covered');
  data['review_input_manifest'] = reviewManifest({
    files: [
      {
        path: 'artifacts/test-case-ir.json',
        artifact_type: 'test_case_ir',
        sha256: 'sha256:' + '2'.repeat(64),
      },
    ],
  });
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('禁止产物'),
    ),
  );
});

test('g4 blocks manifest entry without artifact type', () => {
  const data = artifacts('covered');
  data['review_input_manifest'] = reviewManifest({
    files: [
      {
        path: 'artifacts/test-case-ir.json',
        sha256: 'sha256:' + '2'.repeat(64),
      },
    ],
  });
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('缺少 artifact_type'),
    ),
  );
});

test('g4 blocks tampered review manifest', () => {
  const data = artifacts('covered');
  data['review_input_manifest']['files'][0]['sha256'] =
    'sha256:' + '9'.repeat(64);
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('评审输入清单封存校验失败'),
    ),
  );
});

test('g4 blocks tampered ledger', () => {
  const data = artifacts('covered');
  data['coverage_obligation_ir']['obligations'][0]['risk_level'] = 'LOW';
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('封存校验失败'),
    ),
  );
});

test('g3 legacy v1 skips coverage checks', () => {
  const data = artifacts('uncovered');
  data['test_case_ir']['schema_version'] = '1.0';
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'pass', result['blockers']);
});

test('g5 accepts closed sealed ledger', () => {
  const result = check_gate('G5', sealG5(artifacts('covered')));
  assert.equal(result['status'], 'pass', result['blockers']);
});

test('g5 blocks uncovered and stale', () => {
  const uncovered = artifacts('uncovered');
  uncovered['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  uncovered['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  assert.equal(check_gate('G5', sealG5(uncovered))['status'], 'fail');
  assert.equal(
    check_gate('G5', sealG5(artifacts('stale')))['status'],
    'fail',
  );
});

test('g5 blocks tampered ledger', () => {
  const data = sealG5(artifacts('covered'));
  data['coverage_obligation_ir']['obligations'][0]['status'] = 'uncovered';
  const result = check_gate('G5', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('封存校验失败'),
    ),
  );
});

test('g5 blocks expired waiver', () => {
  const data = artifacts('covered');
  data['coverage_obligation_ir']['obligations'][0]['risk_level'] = 'HIGH';
  data['coverage_obligation_ir']['obligations'][0]['status'] = 'waived';
  sealG5(data);
  const waiver = create_waiver(
    waiverRequest('HIGH', {
      approved_at: '2020-01-01T00:00:00Z',
      expires_at: '2020-01-15T00:00:00Z',
    }),
    data['coverage_obligation_ir'],
    { key: 'k', now: '2020-01-01T00:00:00Z' },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G5', data),
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('过期'),
    ),
  );
});

test('g5 accepts valid waiver for raw uncovered', () => {
  const data = artifacts('uncovered');
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  data['coverage_disposition_ir'] = {
    dispositions: [
      {
        obligation_id: 'COB-1',
        requested_disposition: 'pending',
        rationale: 'environment unavailable',
      },
    ],
  };
  sealG5(data);
  const waiver = create_waiver(
    criticalRequest({
      release_signoff: { approved_by: 'release-lead@example.com' },
    }),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G5', data),
  );
  assert.equal(result['status'], 'pass', result['blockers']);

  const without: Obj = {};
  for (const [key, value] of Object.entries(data)) {
    if (key !== 'coverage_waiver') without[key] = value;
  }
  const missing = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G5', without),
  );
  assert.equal(missing['status'], 'fail');
});

test('g5 fails closed when key missing for waiver', () => {
  const data = artifacts('uncovered');
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  sealG5(data);
  const waiver = create_waiver(
    criticalRequest({
      release_signoff: { approved_by: 'release-lead@example.com' },
    }),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: undefined }, () =>
    check_gate('G5', data),
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('ATD_LEDGER_KEY'),
    ),
  );
});

test('g5 critical waiver requires release signoff', () => {
  const data = artifacts('covered');
  data['coverage_obligation_ir']['obligations'][0]['status'] = 'waived';
  sealG5(data);
  const waiver = create_waiver(
    criticalRequest(),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G5', data),
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('release_signoff'),
    ),
  );

  for (const junk of [false, 0, { approved_by: false }]) {
    const signed = create_waiver(
      criticalRequest({ release_signoff: junk }),
      data['coverage_obligation_ir'],
      { key: 'k', now: APPROVED_AT },
    );
    data['coverage_waiver'] = { waivers: [signed] };
    const junkResult = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
      check_gate('G5', data),
    );
    assert.equal(junkResult['status'], 'fail', JSON.stringify(junk));
  }

  const signed = create_waiver(
    criticalRequest({
      release_signoff: { approved_by: 'release-lead@example.com' },
    }),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [signed] };
  const passResult = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G5', data),
  );
  assert.equal(passResult['status'], 'pass', passResult['blockers']);
});

test('obligation profile activates v2 for schema 1 cases', () => {
  const data = artifacts('uncovered');
  data['test_case_ir']['schema_version'] = '1.0';
  data['run'] = { coverage_profile: 'obligation-v1' };
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'fail', result['blockers']);
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('仍未覆盖'),
    ),
    result['blockers'],
  );
});

test('legacy profile skips v2 even with ledger', () => {
  const data = artifacts('uncovered');
  data['run'] = { coverage_profile: 'legacy' };
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'pass', result['blockers']);
});

test('unknown profile fails closed with ledger', () => {
  const data = artifacts('uncovered');
  data['test_case_ir']['schema_version'] = '1.0';
  data['run'] = { coverage_profile: 'obligation-v2' };
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'fail', result['blockers']);
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('仍未覆盖'),
    ),
    result['blockers'],
  );
});

test('g4 requires review obligations artifact', () => {
  const data = artifacts('covered');
  delete data['review_obligations'];
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('review-obligations'),
    ),
  );
});

test('g4 requires merge audit marker', () => {
  const data = artifacts('covered');
  delete data['review_obligations']['merged_at'];
  delete data['review_obligations']['merge_audit'];
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('review_obligations_merged'),
    ),
  );
});

test('g4 requires prior disposition for waiver', () => {
  const data = artifacts('pending');
  data['test_point_ir']['test_points'][0]['coverage_evidence'] = [];
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  const waiver = create_waiver(
    criticalRequest(),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G4', data),
  );
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('先前 N/A/pending 处置'),
    ),
    result['blockers'],
  );
});

test('g4 blocks point covered at medium', () => {
  const data = artifacts('point_covered');
  data['coverage_obligation_ir']['obligations'][0]['risk_level'] = 'MEDIUM';
  // 只保留点级证据，避免 reconcile 升级为 covered。
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  reseal(data);
  const result = check_gate('G4', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('点级覆盖'),
    ),
    result['blockers'],
  );
});

test('g5 blocks point covered', () => {
  const data = artifacts('point_covered');
  data['coverage_obligation_ir']['obligations'][0]['risk_level'] = 'LOW';
  data['test_case_ir']['test_cases'][0]['coverage_evidence'] = [];
  sealG5(data);
  const result = check_gate('G5', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('point_covered'),
    ),
    result['blockers'],
  );
});

function profile(data: Obj): Obj {
  data['run'] = { coverage_profile: 'obligation-v1' };
  return data;
}

function requirement(extra: Obj = {}): Obj {
  return {
    id: 'REQ-1',
    title: 't',
    description: 'd',
    type: 'functional',
    priority: 'P0',
    acceptance_criteria: ['ok'],
    source_refs: [{ document: 'PRD-1' }],
    trust_level: 'explicit_requirement',
    confidence: 1.0,
    status: 'active',
    ...extra,
  };
}

test('g1 blocks p0 without structured facts or pending info', () => {
  const data = profile({
    requirement_ir: { requirements: [requirement()] },
  });
  const result = check_gate('G1', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('pending_info'),
    ),
  );
});

test('g1 accepts pending info', () => {
  const data = profile({
    requirement_ir: {
      requirements: [requirement({ pending_info: ['需要产品补充阈值'] })],
    },
  });
  assert.equal(check_gate('G1', data)['status'], 'pass');
});

test('g1 accepts structured facts', () => {
  const data = profile({
    requirement_ir: {
      requirements: [
        requirement({ boundaries: [{ field: 'amount', min: 1 }] }),
      ],
    },
  });
  assert.equal(check_gate('G1', data)['status'], 'pass');
});

function strategy(extra: Obj = {}): Obj {
  return {
    scope: { in_scope: ['x'] },
    objectives: ['verify'],
    risk_level: 'HIGH',
    methods: [
      {
        name: 'boundary-value',
        rationale: 'r',
        risks_covered: ['RISK-1'],
      },
    ],
    test_dimensions: ['boundary'],
    coverage_targets: { requirements: '100%' },
    inapplicable_methods: [],
    ...extra,
  };
}

test('g2 requires family and risk tier targets', () => {
  const data = profile({ strategy_ir: strategy() });
  const result = check_gate('G2', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('coverage_targets'),
    ),
  );
});

test('g2 accepts declared family and method', () => {
  const data = profile({
    strategy_ir: strategy({
      coverage_targets: {
        requirements: '100%',
        families: { boundary: { HIGH: '100%' } },
        risk_tiers: { HIGH: '100%' },
      },
    }),
  });
  assert.equal(
    check_gate('G2', data)['status'],
    'pass',
    check_gate('G2', data)['blockers'],
  );
});

test('g2 blocks dimension without method or target', () => {
  const data = profile({
    strategy_ir: strategy({
      test_dimensions: ['boundary', 'state'],
      coverage_targets: {
        requirements: '100%',
        families: { boundary: { HIGH: '100%' } },
        risk_tiers: { HIGH: '100%' },
      },
    }),
  });
  const result = check_gate('G2', data);
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['blockers'] as string[]).some((blocker) =>
      blocker.includes('state'),
    ),
  );
});

test('covered obligation supersedes lingering waiver', () => {
  const data = artifacts('covered');
  data['run'] = { coverage_profile: 'obligation-v1' };
  const waiver = create_waiver(
    criticalRequest(),
    data['coverage_obligation_ir'],
    { key: 'k', now: APPROVED_AT },
  );
  data['coverage_waiver'] = { waivers: [waiver] };
  const result = withEnv({ ATD_LEDGER_KEY: 'k' }, () =>
    check_gate('G4', data),
  );
  assert.equal(result['status'], 'pass', result['blockers']);
});

function g2Strategy(overrides: Obj = {}): Obj {
  return {
    strategy_id: 'STR-G2',
    scope: { in_scope: ['login'], out_of_scope: [] },
    objectives: ['verify lockout threshold'],
    risk_level: 'HIGH',
    test_dimensions: ['boundary'],
    methods: [{
      id: 'boundary-value',
      name: '边界值分析',
      rationale: 'threshold boundaries',
      risks_covered: ['off-by-one'],
    }],
    coverage_targets: {
      boundary: { CRITICAL: 'all', HIGH: 'all', MEDIUM: 'all', LOW: 'core' },
    },
    key_scenarios: ['5th failure locks'],
    inapplicable_methods: [],
    pending_items: [],
    ...overrides,
  };
}

test('G2 resolves strategy methods by catalog id when name is display', () => {
  const data = {
    run: { coverage_profile: 'obligation-v1' },
    strategy_ir: g2Strategy(),
  };
  const result = check_gate('G2', data);
  assert.equal(result['status'], 'pass', JSON.stringify(result['blockers']));
});

test('G2 resolves family/dimension test dimension labels', () => {
  const data = {
    run: { coverage_profile: 'obligation-v1' },
    strategy_ir: g2Strategy({ test_dimensions: ['boundary/threshold'] }),
  };
  const result = check_gate('G2', data);
  assert.equal(result['status'], 'pass', JSON.stringify(result['blockers']));
});

test('obligation profile uses ledger instead of legacy per-requirement categories', () => {
  const data = profile(artifacts('covered'));
  const requirement = data['requirement_ir']['requirements'][0];
  requirement['roles'] = ['admin'];
  requirement['exceptions'] = ['操作超时'];
  requirement['states'] = ['locked'];
  requirement['boundaries'] = [{ field: 'amount', min: 1 }];
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'pass', JSON.stringify(result['blockers']));
});

test('legacy profile still requires per-requirement categories', () => {
  const data = artifacts('covered');
  data['run'] = { coverage_profile: 'legacy' };
  const requirement = data['requirement_ir']['requirements'][0];
  requirement['roles'] = ['admin'];
  requirement['exceptions'] = ['操作超时'];
  requirement['states'] = ['locked'];
  requirement['boundaries'] = [{ field: 'amount', min: 1 }];
  const result = check_gate('G3', data);
  assert.equal(result['status'], 'fail');
  const blockers = result['blockers'] as string[];
  for (const expected of [
    '角色/权限没有权限测试点',
    '异常路径没有异常测试点',
    '状态变化没有状态测试点',
    '边界条件没有边界测试点',
  ]) {
    assert.ok(
      blockers.some((blocker) => blocker.includes(expected)),
      expected,
    );
  }
});
