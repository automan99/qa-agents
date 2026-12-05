import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const SCHEMAS = repoPath('schemas');
const HASH = 'sha256:' + 'd'.repeat(64);

function envelope(artifactId: string, artifactType: string): Record<string, unknown> {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1@v2#1' }],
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

test('document diff ir', () => {
  assertValid(
    {
      ...envelope('DD-IR-1', 'document_diff_ir'),
      document_id: 'PRD-1',
      old_version: 'v1',
      new_version: 'v2',
      changes: [
        {
          change_id: 'CHG-TXT-1',
          section: '1.1',
          change_type: 'MODIFY',
          old_hash: HASH,
          new_hash: HASH,
          summary: 'minimum changed',
        },
      ],
    },
    'document-diff-ir.schema.json',
  );
});

test('change ir', () => {
  assertValid(
    {
      ...envelope('CHG-IR-1', 'change_ir'),
      changes: [
        {
          change_id: 'CHG-1',
          change_type: 'MODIFY',
          entity_type: 'business_rule',
          entity_id: 'BR-1',
          before: { minimum: 100 },
          after: { minimum: 200 },
          change_dimensions: ['business_rule', 'boundary'],
          source_refs: [{ document: 'PRD-1@v2#1' }],
          confidence: 0.96,
          requires_confirmation: false,
        },
      ],
    },
    'change-ir.schema.json',
  );
});

test('impact ir', () => {
  assertValid(
    {
      ...envelope('IMP-IR-1', 'impact_ir'),
      impact_id: 'IMP-1',
      change_id: 'CHG-1',
      affected_assets: [
        {
          asset_id: 'TP-1',
          impact_type: 'MODIFY',
          impact_level: 'HIGH',
          reason: 'boundary changed',
        },
        {
          asset_id: 'TC-1',
          impact_type: 'MODIFY',
          impact_level: 'HIGH',
          reason: 'expected result changed',
        },
      ],
    },
    'impact-ir.schema.json',
  );
});

test('change set', () => {
  assertValid(
    {
      ...envelope('CS-IR-1', 'change_set'),
      change_set_id: 'CS-1',
      base_version: 'V1',
      target_version: 'V2',
      changes: [
        { asset_id: 'TC-1', action: 'MODIFIED' },
        { asset_id: 'TC-2', action: 'UNCHANGED' },
      ],
      review_status: 'PENDING',
    },
    'change-set.schema.json',
  );
});

test('regression report', () => {
  assertValid(
    {
      ...envelope('REG-1', 'regression_report'),
      report_id: 'REG-1',
      change_set_id: 'CS-1',
      unaffected_assets_verified: true,
      regressions: [],
      verdict: 'pass',
      review_status: 'COMPLETE',
    },
    'regression-report.schema.json',
  );
});
