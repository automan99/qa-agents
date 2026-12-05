import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const SCHEMAS = repoPath('schemas');
const HASH = 'sha256:' + 'a'.repeat(64);

function envelope(artifactId: string, artifactType: string): Record<string, unknown> {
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

function point(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'TP-1',
    title: 'timeout',
    module: 'order',
    category: 'state',
    requirement_ids: ['R-1'],
    source_refs: [{ document: 'PRD-1@v1#1' }],
    status: 'active',
    ...overrides,
  };
}

function assertValid(data: unknown, schemaName: string): void {
  const errors = validateArtifact(data, join(SCHEMAS, schemaName), SCHEMAS);
  assert.deepEqual(errors, []);
}

test('test point console fields', () => {
  assertValid(
    {
      ...envelope('TP-IR-1', 'test_point_ir'),
      test_points: [
        point({
          priority: 'P0',
          coverage_dimensions: ['state_transition', 'boundary'],
          interface_refs: [
            {
              operation_id: 'cancelOrder',
              method: 'POST',
              path: '/orders/{id}/cancel',
            },
          ],
          expected_summary: 'order cancelled after 15 minutes',
        }),
      ],
    },
    'test-point-ir.schema.json',
  );
});

test('invalid priority rejected', () => {
  const data = {
    ...envelope('TP-IR-2', 'test_point_ir'),
    test_points: [point({ priority: 'P9' })],
  };
  const errors = validateArtifact(
    data,
    join(SCHEMAS, 'test-point-ir.schema.json'),
    SCHEMAS,
  );
  assert.ok(errors.length > 0);
});

test('test case console fields', () => {
  assertValid(
    {
      ...envelope('TC-IR-1', 'test_case_ir'),
      test_cases: [
        {
          case_id: 'TC-1',
          title: 'timeout',
          module: 'order',
          priority: 'P1',
          test_type: 'functional',
          design_method: 'state-transition',
          preconditions: ['order pending'],
          test_data: [{ minutes: 16 }],
          steps: ['wait 16 minutes'],
          expected_results: ['order cancelled'],
          requirement_ids: ['R-1'],
          test_point_ids: ['TP-1'],
          source_refs: [{ document: 'PRD-1@v1#1' }],
          version: 1,
          change_status: 'NEW',
          status: 'draft',
          coverage_dimensions: ['state_transition'],
          interface_refs: [{ operation_id: 'cancelOrder' }],
        },
      ],
    },
    'test-case-ir.schema.json',
  );
});

test('requirement hierarchy fields', () => {
  assertValid(
    {
      ...envelope('REQ-IR-1', 'requirement_ir'),
      requirements: [
        {
          id: 'REQ-1',
          title: 'timeout',
          description: 'order times out',
          type: 'functional',
          priority: 'P0',
          acceptance_criteria: ['cancelled after 15 minutes'],
          source_refs: [{ document: 'PRD-1@v1#1' }],
          trust_level: 'explicit_requirement',
          confidence: 1.0,
          status: 'active',
          feature_ref: 'F-ORDER',
          layer: '系统',
          sub_feature_ref: 'SF-TIMEOUT',
        },
      ],
    },
    'requirement-ir.schema.json',
  );
});

test('run manifest host', () => {
  const base = {
    run_id: 'R1',
    project_id: 'P1',
    task_id: 'R1',
    dag: 'first-design',
    state: 'running',
    created_at: '2026-12-04T10:00:00Z',
    schema_version: '1.8',
    tool_contract_version: '1.8',
    inputs: [],
    phases: {},
  };
  assertValid({ ...base, host: 'claude-code' }, 'run-manifest.schema.json');
  const errors = validateArtifact(
    { ...base, host: 'unknown' },
    join(SCHEMAS, 'run-manifest.schema.json'),
    SCHEMAS,
  );
  assert.ok(errors.length > 0);
});
