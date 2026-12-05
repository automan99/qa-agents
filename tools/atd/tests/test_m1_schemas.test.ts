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

function assertValid(data: unknown, schemaName: string): void {
  const errors = validateArtifact(data, join(SCHEMAS, schemaName), SCHEMAS);
  assert.deepEqual(errors, []);
}

test('strategy ir', () => {
  assertValid(
    {
      ...envelope('STR-IR-1', 'strategy_ir'),
      strategy_id: 'STR-1',
      scope: { in_scope: ['order'], out_of_scope: ['inventory'] },
      objectives: ['verify minimum amount'],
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
      key_scenarios: ['199.99 rejected', '200 accepted'],
      inapplicable_methods: [
        { name: 'performance', reason: 'no threshold defined' },
      ],
      pending_items: [],
    },
    'strategy-ir.schema.json',
  );
});

test('test model ir', () => {
  assertValid(
    {
      ...envelope('TM-IR-1', 'test_model_ir'),
      models: [
        {
          id: 'TM-1',
          type: 'state_transition',
          description: 'order states',
          states: ['created', 'paid', 'cancelled'],
          transitions: [{ from: 'created', to: 'paid', event: 'pay' }],
        },
      ],
    },
    'test-model-ir.schema.json',
  );
});

test('risk ir', () => {
  assertValid(
    {
      ...envelope('RISK-IR-1', 'risk_ir'),
      risks: [
        {
          id: 'RISK-1',
          description: 'VIP limit undefined',
          category: 'requirement_ambiguity',
          level: 'HIGH',
          affected_requirements: ['REQ-2'],
          mitigation: 'confirm with product owner',
        },
      ],
    },
    'risk-ir.schema.json',
  );
});

test('experience context', () => {
  assertValid(
    {
      ...envelope('EXP-CTX-1', 'experience_context'),
      experiences: [
        {
          id: 'EXP-1',
          content: 'historical minimum amount defect',
          source: 'defect-history',
          applicability: 'order amount boundaries',
          confidence: 0.8,
          reuse_policy: 'pattern_only',
        },
      ],
    },
    'experience-context.schema.json',
  );
});
