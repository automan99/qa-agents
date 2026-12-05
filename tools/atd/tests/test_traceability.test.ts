import assert from 'node:assert/strict';
import { test } from 'node:test';

import { build_traceability } from '../traceability.js';

test('coverage and orphans', () => {
  const artifacts = {
    requirement_ir: { requirements: [{ id: 'REQ-1' }] },
    business_rule_ir: {
      rules: [{ id: 'BR-1', requirement_ids: ['REQ-1'] }],
    },
    test_point_ir: {
      test_points: [
        { id: 'TP-1', requirement_ids: ['REQ-1'], rule_ids: ['BR-1'] },
      ],
    },
    test_case_ir: {
      test_cases: [
        {
          case_id: 'TC-1',
          test_point_ids: ['TP-1'],
          requirement_ids: ['REQ-1'],
        },
        {
          case_id: 'TC-2',
          test_point_ids: ['TP-404'],
          requirement_ids: ['REQ-1'],
        },
      ],
    },
  };
  const result = build_traceability(artifacts);
  assert.equal(result['coverage']['requirements']['covered'], 1);
  assert.equal((result['orphans']['test_cases'] as string[]).includes('TC-2'), true);
  assert.deepEqual(result['uncovered_requirements'], []);
});

test('missing artifacts do not raise', () => {
  const result = build_traceability({});
  assert.equal(result['coverage']['requirements']['total'], 0);
  assert.deepEqual(result['orphans']['test_cases'], []);
});
