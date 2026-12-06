import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { buildAutomationGolden } from '../../../evaluation/build_automation_golden.js';
import { automationCoverageContentHash } from '../automation_coverage.js';
import { manifestContentHash } from '../code_sync.js';
import { loadJson } from '../common.js';
import { executionReportContentHash } from '../execution_record.js';
import { ARTIFACT_SCHEMAS, validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

type Dict = Record<string, any>;

const SCHEMAS_DIR = repoPath('schemas');
const BASELINE_MANIFEST = 'automation-baseline-manifest.json';

function collectContentHashes(root: string): Record<string, string> {
  const hashes: Record<string, string> = {};
  const artifactsDir = join(root, 'artifacts');
  for (const name of readdirSync(artifactsDir).sort()) {
    if (!name.endsWith('.json')) continue;
    const data = loadJson(join(artifactsDir, name)) as Dict;
    if (typeof data['content_hash'] === 'string') {
      hashes[`artifacts/${name}`] = data['content_hash'];
    }
  }
  return hashes;
}

test('golden builder produces contract reference with E-G1..E-G5 and assurance_open', async (t) => {
  const dir = await tempDir(t);
  const result = buildAutomationGolden(dir.path) as Dict;
  assert.ok(result && typeof result === 'object');

  for (const name of [
    'run.json',
    'artifacts/test-case-ir.json',
    'artifacts/interface-ir.json',
    'artifacts/automation-design-ir.json',
    'artifacts/automation-plan-ir.json',
    'artifacts/code-manifest.json',
    'artifacts/execution-report-ir.json',
    'artifacts/automation-review-report.json',
    'artifacts/automation-coverage-ir.json',
    'gates/E-G1.json',
    'gates/E-G2.json',
    'gates/E-G3.json',
    'gates/E-G4.json',
    'gates/E-G5.json',
    BASELINE_MANIFEST,
  ]) {
    assert.ok(existsSync(join(dir.path, name)), name);
  }
  assert.ok(existsSync(join(dir.path, 'workspace', 'code')), 'workspace/code');

  const run = loadJson(join(dir.path, 'run.json')) as Dict;
  assert.equal(run['assurance_scope'], 'contract');
  assert.equal(run['run_id'], 'RUN-AUTO-001');

  for (const gate of ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5']) {
    const result = loadJson(join(dir.path, 'gates', `${gate}.json`)) as Dict;
    assert.equal(result['status'], 'pass', `${gate}: ${JSON.stringify(result['blockers'])}`);
  }

  const eg5 = loadJson(join(dir.path, 'gates', 'E-G5.json')) as Dict;
  assert.equal(eg5['assurance_scope'], 'contract');
  assert.equal(eg5['assurance_open'], true);

  // contract scope 不声明正式保障：mock 证据下 verified 必须为 0/false。
  const coverage = loadJson(
    join(dir.path, 'artifacts', 'automation-coverage-ir.json'),
  ) as Dict;
  assert.equal(coverage['summary']['verified'], 0);
  assert.equal(coverage['assurance_open'], true);
  for (const obligation of coverage['obligations'] as Dict[]) {
    assert.equal(obligation['verified'], false, String(obligation['obligation_id']));
    assert.notEqual(obligation['disposition'], 'covered');
  }
  assert.ok((coverage['obligations'] as Dict[]).length > 0);

  const manifest = loadJson(join(dir.path, BASELINE_MANIFEST)) as Dict;
  assert.equal(manifest['parent_baseline_id'], null);
  assert.equal(manifest['change_set_hash'], null);
});

test('golden reference artifacts are schema-valid', async (t) => {
  const dir = await tempDir(t);
  buildAutomationGolden(dir.path);

  const artifactsDir = join(dir.path, 'artifacts');
  const names = readdirSync(artifactsDir).sort();
  assert.ok(names.length > 0);
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const data = loadJson(join(artifactsDir, name)) as Dict;
    const artifactType = data['artifact_type'];
    assert.equal(
      typeof artifactType,
      'string',
      `${name} must declare artifact_type`,
    );
    const schemaName = ARTIFACT_SCHEMAS[artifactType as string];
    assert.ok(schemaName, `no schema registered for ${artifactType} (${name})`);
    const errors = validateArtifact(
      data,
      join(SCHEMAS_DIR, schemaName),
      SCHEMAS_DIR,
    );
    assert.deepEqual(errors, [], `${name}: ${errors.join('; ')}`);
  }

  const manifest = loadJson(join(dir.path, BASELINE_MANIFEST)) as Dict;
  const errors = validateArtifact(
    manifest,
    join(SCHEMAS_DIR, 'automation-baseline-manifest.schema.json'),
    SCHEMAS_DIR,
  );
  assert.deepEqual(errors, [], `baseline manifest: ${errors.join('; ')}`);
});

test('golden builds are deterministic in content hashes', async (t) => {
  const first = await tempDir(t);
  const second = await tempDir(t);
  buildAutomationGolden(first.path);
  buildAutomationGolden(second.path);

  // 时间戳不参与 content_hash；两次构建的产物哈希必须一致。
  assert.deepEqual(
    collectContentHashes(first.path),
    collectContentHashes(second.path),
  );

  const firstManifest = loadJson(join(first.path, BASELINE_MANIFEST)) as Dict;
  const secondManifest = loadJson(join(second.path, BASELINE_MANIFEST)) as Dict;
  assert.deepEqual(firstManifest['files'], secondManifest['files']);
  assert.deepEqual(firstManifest['code_files'], secondManifest['code_files']);
  assert.equal(
    firstManifest['code_manifest_hash'],
    secondManifest['code_manifest_hash'],
  );
});

test('committed reference content hashes match owning module recipes', () => {
  const root = repoPath(
    'evaluation',
    'golden-dataset',
    'automation',
    'reference',
    'AUTO-001',
  );
  const coverage = loadJson(
    join(root, 'artifacts', 'automation-coverage-ir.json'),
  ) as Dict;
  assert.equal(
    coverage['content_hash'],
    automationCoverageContentHash(coverage),
    'automation-coverage-ir must match automation_coverage recipe',
  );

  const manifest = loadJson(join(root, 'artifacts', 'code-manifest.json')) as Dict;
  assert.equal(
    manifest['content_hash'],
    manifestContentHash(manifest),
    'code-manifest must match code_sync recipe',
  );

  const execution = loadJson(
    join(root, 'artifacts', 'execution-report-ir.json'),
  ) as Dict;
  assert.equal(
    execution['content_hash'],
    executionReportContentHash(execution),
    'execution-report-ir must match execution_record recipe',
  );
});
