import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli, tempDir } from './helpers.js';

const HASH = 'sha256:' + 'a'.repeat(64);

function envelope(artifactId: string, artifactType: string): Record<string, any> {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'RUN-1',
    source_refs: [{ document: 'DOC-1' }],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: HASH,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
  };
}

function point(id: string): Record<string, any> {
  return {
    id,
    title: `Point ${id}`,
    module: 'order',
    category: 'positive',
    requirement_ids: ['REQ-1'],
    source_refs: [{ document: 'DOC-1' }],
    status: 'draft',
  };
}

async function makeRun(t: Parameters<typeof tempDir>[0]): Promise<string> {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'RUN-1', project_id: 'P1', task_id: 'RUN-1' }),
  );
  writeFileSync(
    join(run, 'artifacts', 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      obligations: [
        { obligation_id: 'O1', source_refs: [{ requirement_id: 'REQ-1' }] },
        { obligation_id: 'O2', source_refs: [{ requirement_id: 'REQ-1' }] },
        { obligation_id: 'O3', source_refs: [{ requirement_id: 'REQ-2' }] },
      ],
    }),
  );
  writeFileSync(
    join(run, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({
      artifact_type: 'requirement_ir',
      requirements: [{ id: 'REQ-1' }, { id: 'REQ-2' }],
    }),
  );
  writeFileSync(
    join(run, 'artifacts', 'test-point-ir.json'),
    JSON.stringify({
      artifact_type: 'test_point_ir',
      test_points: Array.from({ length: 25 }, (_, index) => ({
        id: `TP-${index + 1}`,
        module: index < 12 ? 'order' : 'auth',
      })),
    }),
  );
  return run;
}

test('partition-obligations writes complete disjoint shards and source-only slices', async (t) => {
  const run = await makeRun(t);
  const result = await runCli([
    'partition-obligations',
    '--run-dir',
    run,
    '--max-shards',
    '2',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout) as Record<string, any>;
  assert.equal(plan['shards'].length, 2);
  const ids = (plan['shards'] as Array<Record<string, any>>)
    .flatMap((shard) => shard['ids'])
    .sort();
  assert.deepEqual(ids, ['O1', 'O2', 'O3']);

  const slice = JSON.parse(
    readFileSync(plan['shards'][0]['slice_path'], 'utf8'),
  ) as Record<string, any>;
  assert.ok((slice['obligations'] as unknown[]).length > 0);
  assert.ok(!('test_cases' in slice));
  assert.ok(!('test_points' in slice));

  const runJson = JSON.parse(readFileSync(join(run, 'run.json'), 'utf8'));
  assert.deepEqual(runJson['gates'] ?? {}, {});
});

test('partition-test-points writes chunks with unique case prefixes', async (t) => {
  const run = await makeRun(t);
  const result = await runCli([
    'partition-test-points',
    '--run-dir',
    run,
    '--max-shards',
    '4',
    '--chunk-size',
    '10',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout) as Record<string, any>;
  const shards = plan['shards'] as Array<Record<string, any>>;
  assert.equal(
    shards.flatMap((shard) => shard['ids']).length,
    25,
  );
  const prefixes = shards.map((shard) => shard['case_id_prefix']);
  assert.equal(new Set(prefixes).size, prefixes.length);
});

test('merge-test-points rejects duplicate ids', async (t) => {
  const run = await makeRun(t);
  const pointsDir = join(run, 'artifacts', 'test-points');
  mkdirSync(pointsDir, { recursive: true });
  writeFileSync(
    join(pointsDir, 'a.json'),
    JSON.stringify({ ...envelope('TP-IR-A', 'test_point_ir'), test_points: [point('TP-1')] }),
  );
  writeFileSync(
    join(pointsDir, 'b.json'),
    JSON.stringify({ ...envelope('TP-IR-B', 'test_point_ir'), test_points: [point('TP-1')] }),
  );

  const result = await runCli(['merge-test-points', '--run-dir', run]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /重复/);
});
