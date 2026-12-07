import assert from 'node:assert/strict';
import test from 'node:test';

import { checkGate } from '../gate.js';

test('G1 blocks missing source_refs', () => {
  const artifacts = {
    requirement_ir: { requirements: [{ id: 'REQ-1', source_refs: [] }] },
  };
  const result = checkGate('G1', artifacts);
  assert.equal(result['status'], 'fail');
  assert.ok(result['blockers'].some((item: string) => item.includes('source_refs')));
});

test('G1 blocks unresolved conflict', () => {
  const artifacts = {
    requirement_ir: { requirements: [] },
    conflict_ir: { conflicts: [{ id: 'CF-1', status: 'open' }] },
  };
  const result = checkGate('G1', artifacts);
  assert.equal(result['status'], 'fail');
});

test('G1 blocks open medium ambiguity on a P0 requirement', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [{
        id: 'REQ-1',
        priority: 'P0',
        source_refs: [{ document: 'PRD-1#1' }],
        ambiguities: [{
          id: 'AMB-1',
          description: '30 分钟边界行为未定义',
          severity: 'medium',
          status: 'open',
        }],
      }],
    },
  };
  const result = checkGate('G1', artifacts);
  assert.equal(result['status'], 'fail');
  assert.ok(result['blockers'].some((item: string) => item.includes('AMB-1')));
});

test('G1 allows open medium ambiguity on a low priority requirement', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [{
        id: 'REQ-1',
        priority: 'P2',
        source_refs: [{ document: 'PRD-1#1' }],
        ambiguities: [{
          id: 'AMB-1',
          description: '边界行为未定义',
          severity: 'medium',
          status: 'open',
        }],
      }],
    },
  };
  const result = checkGate('G1', artifacts);
  assert.equal(result['status'], 'pass');
});

test('G4 blocks family zero-obligation diagnostics', () => {
  const artifacts = {
    requirement_ir: { requirements: [{ id: 'REQ-1' }] },
    coverage_obligation_ir: {
      diagnostics: [{
        severity: 'blocker',
        family: 'security',
        message: 'security 族适用谓词为 true，但生成 0 条义务',
      }],
    },
  };
  const result = checkGate('G4', artifacts);
  assert.equal(result['status'], 'fail');
  assert.ok(
    result['blockers'].some((item: string) =>
      item.includes('security 族适用谓词为 true，但生成 0 条义务'),
    ),
  );
});

test('G4 blocks case without expected_results', () => {
  const artifacts = {
    requirement_ir: { requirements: [{ id: 'REQ-1' }] },
    test_point_ir: {
      test_points: [{ id: 'TP-1', requirement_ids: ['REQ-1'] }],
    },
    test_case_ir: {
      test_cases: [
        {
          case_id: 'TC-1',
          test_point_ids: ['TP-1'],
          requirement_ids: ['REQ-1'],
          expected_results: [],
        },
      ],
    },
  };
  const result = checkGate('G4', artifacts);
  assert.equal(result['status'], 'fail');
});

test('G4 passes complete case', () => {
  const artifacts = {
    requirement_ir: { requirements: [{ id: 'REQ-1', priority: 'P0' }] },
    test_point_ir: {
      test_points: [{ id: 'TP-1', requirement_ids: ['REQ-1'] }],
    },
    test_case_ir: {
      test_cases: [
        {
          case_id: 'TC-1',
          test_point_ids: ['TP-1'],
          requirement_ids: ['REQ-1'],
          expected_results: ['rejected'],
          source_refs: [{ document: 'PRD-001#1' }],
          preconditions: ['user is logged in'],
          test_data: [{ amount: 199.99 }],
          steps: ['submit the order'],
        },
      ],
    },
    review_report: {
      verdict: 'pass',
      review_status: 'complete',
      blockers: [],
      score: 95,
    },
  };
  const result = checkGate('G4', artifacts);
  assert.equal(result['status'], 'pass');
});
