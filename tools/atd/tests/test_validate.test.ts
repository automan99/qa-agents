import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const SCHEMAS = repoPath('schemas');

test('valid requirement ir passes', () => {
  const data = {
    artifact_id: 'REQ-IR-001',
    artifact_type: 'requirement_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-001@v1#1.1' }],
    created_by: 'requirement-analyzer',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: 'sha256:' + '0'.repeat(64),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    requirements: [
      {
        id: 'REQ-001',
        title: 'Minimum order amount',
        description: 'Orders below 200 are rejected.',
        type: 'functional',
        priority: 'P0',
        acceptance_criteria: ['199.99 rejected', '200 accepted'],
        source_refs: [{ document: 'PRD-001@v1#1.1' }],
        trust_level: 'explicit_requirement',
        confidence: 1.0,
        status: 'active',
      },
    ],
  };
  const errors = validateArtifact(
    data,
    join(SCHEMAS, 'requirement-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
});

test('missing source refs fails', () => {
  const data = {
    artifact_id: 'R',
    artifact_type: 'requirement_ir',
    requirements: [],
  };
  const errors = validateArtifact(
    data,
    join(SCHEMAS, 'requirement-ir.schema.json'),
    SCHEMAS,
  );
  assert.ok(errors.some((error) => error.includes('source_refs')));
});
