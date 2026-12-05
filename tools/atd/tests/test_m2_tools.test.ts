import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { buildDocumentDiffIr } from '../doc_diff.js';
import { buildImpactIr, propagateImpact } from '../impact.js';
import { validateArtifact } from '../validate.js';
import { repoPath, runCli, tempDir } from './helpers.js';

const SCHEMAS = repoPath('schemas');

test('document diff ir is deterministic and schema valid', () => {
  const first = buildDocumentDiffIr(
    '# Rule\nminimum 100',
    '# Rule\nminimum 200',
    'PRD-1',
    'v1',
    'v2',
  );
  const second = buildDocumentDiffIr(
    '# Rule\nminimum 100',
    '# Rule\nminimum 200',
    'PRD-1',
    'v1',
    'v2',
  );
  assert.deepEqual(first, second);
  const errors = validateArtifact(
    first,
    join(SCHEMAS, 'document-diff-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
  const changes = first['changes'] as Array<{ old_hash: string }>;
  assert.ok(changes[0]['old_hash'].startsWith('sha256:'));
});

test('identical documents have no changes', () => {
  const ir = buildDocumentDiffIr('same', 'same', 'PRD-1', 'v1', 'v2');
  assert.deepEqual(ir['changes'], []);
  const errors = validateArtifact(
    ir,
    join(SCHEMAS, 'document-diff-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
});

test('multi-change impact is aggregated', () => {
  const traceability = {
    edges: [
      { from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' },
      { from: 'TP-2', to: 'BR-2', relation: 'VALIDATED_BY' },
    ],
  };
  const assets = {
    test_point_ir: {
      test_points: [
        { id: 'TP-1', module: 'order' },
        { id: 'TP-2', module: 'payment' },
      ],
    },
  };
  const changeIr = {
    changes: [
      { change_id: 'CHG-1', entity_id: 'BR-1', change_type: 'MODIFY' },
      { change_id: 'CHG-2', entity_id: 'BR-2', change_type: 'MODIFY' },
    ],
  };
  const result = propagateImpact(changeIr, traceability, assets);
  const affected = new Set(
    (result['affected_assets'] as Array<{ asset_id: string }>).map(
      (item) => item['asset_id'],
    ),
  );
  assert.deepEqual(affected, new Set(['TP-1', 'TP-2']));
});

test('impact ir is schema valid', () => {
  const ir = buildImpactIr(
    {
      changes: [
        { change_id: 'CHG-1', entity_id: 'BR-1', change_type: 'MODIFY' },
      ],
    },
    { edges: [{ from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' }] },
    { test_point_ir: { test_points: [{ id: 'TP-1', module: 'order' }] } },
  );
  const errors = validateArtifact(
    ir,
    join(SCHEMAS, 'impact-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
  assert.equal(ir['artifact_type'], 'impact_ir');
});

test('doc diff cli', async (t) => {
  const tmp = await tempDir(t);
  const oldPath = join(tmp.path, 'old.md');
  const newPath = join(tmp.path, 'new.md');
  const out = join(tmp.path, 'diff.json');
  writeFileSync(oldPath, '# Rule\nminimum 100', 'utf8');
  writeFileSync(newPath, '# Rule\nminimum 200', 'utf8');
  const result = await runCli([
    'doc-diff',
    '--old',
    oldPath,
    '--new',
    newPath,
    '--out',
    out,
    '--document-id',
    'PRD-1',
    '--old-version',
    'v1',
    '--new-version',
    'v2',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse((await import('node:fs')).readFileSync(out, 'utf8'));
  assert.equal(data['artifact_type'], 'document_diff_ir');
});

test('impact cli', async (t) => {
  const tmp = await tempDir(t);
  const run = join(tmp.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1', task_id: 'R1' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'change-ir.json'),
    JSON.stringify({
      changes: [
        { change_id: 'CHG-1', entity_id: 'BR-1', change_type: 'MODIFY' },
      ],
    }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'traceability.json'),
    JSON.stringify({
      edges: [{ from: 'TP-1', to: 'BR-1', relation: 'VALIDATED_BY' }],
    }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'test-point-ir.json'),
    JSON.stringify({
      artifact_type: 'test_point_ir',
      test_points: [{ id: 'TP-1', module: 'order' }],
    }),
    'utf8',
  );
  const out = join(run, 'artifacts', 'impact-ir.json');
  const result = await runCli([
    'impact',
    '--run-dir',
    run,
    '--change',
    join(run, 'artifacts', 'change-ir.json'),
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse((await import('node:fs')).readFileSync(out, 'utf8'));
  assert.equal(data['artifact_type'], 'impact_ir');
  assert.equal(data['affected_assets'][0]['asset_id'], 'TP-1');
});
