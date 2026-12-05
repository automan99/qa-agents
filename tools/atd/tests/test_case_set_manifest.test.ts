import assert from 'node:assert/strict';
import { cpSync, existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  CaseSetManifestError,
  createCaseSetManifest,
  validateCaseSetManifest,
} from '../case_set_manifest.js';
import { ValueError } from '../common.js';
import { validateArtifact } from '../validate.js';
import { readJson, repoPath, tempDir } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'case-set',
);
const SCHEMAS = repoPath('schemas');

function fixture(...parts: string[]): string {
  return join(FIXTURES, ...parts);
}

/** 把 fixture 复制到临时目录，返回用例集根目录（避免改写仓库 fixture）。 */
async function copyFixture(
  t: { after: (fn: () => void | Promise<void>) => void },
  name: string,
): Promise<string> {
  const dir = await tempDir(t);
  const root = join(dir.path, 'case-set');
  cpSync(fixture(name), root, { recursive: true });
  return root;
}

function manifestPath(root: string): string {
  return join(root, 'case-set-manifest.json');
}

function withoutCreatedAt(
  manifest: Record<string, unknown>,
): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
  delete copy['created_at'];
  return copy;
}

function expectThrowCode(
  fn: () => unknown,
  code: 'E_DUAL_SOURCE' | 'E_MANIFEST_CONFLICT',
): void {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CaseSetManifestError, String(error));
    assert.equal(error.code, code);
    return true;
  });
}

test('yaml-only directory infers yaml and writes the manifest', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  const result = createCaseSetManifest({ sourceRoot: root });

  assert.equal(result.manifest['artifact_type'], 'case_set_manifest');
  assert.equal(result.manifest['source_format'], 'yaml');
  assert.equal(result.manifest['source_root'], '.');
  assert.equal(result.manifest['schema_version'], '2.0');
  assert.equal(result.manifest['case_count'], 2);
  assert.equal(result.manifest['created_by'], 'case-set-manifest');
  assert.match(
    String(result.manifest['content_hash']),
    /^sha256:[a-f0-9]{64}$/,
  );
  assert.match(String(result.manifest['created_at']), /Z$/);

  assert.equal(result.manifestPath, manifestPath(root));
  assert.equal(existsSync(result.manifestPath), true);
  assert.deepEqual(await readJson(result.manifestPath), result.manifest);
});

test('json-only directory infers json', async (t) => {
  const root = await copyFixture(t, 'json-only');
  const result = createCaseSetManifest({ sourceRoot: root });

  assert.equal(result.manifest['source_format'], 'json');
  assert.equal(result.manifest['case_count'], 2);
  assert.equal(existsSync(result.manifestPath), true);
});

test('both YAML and JSON case files raise E_DUAL_SOURCE', async (t) => {
  const root = await copyFixture(t, 'dual-source');
  expectThrowCode(() => createCaseSetManifest({ sourceRoot: root }), 'E_DUAL_SOURCE');
  assert.equal(existsSync(manifestPath(root)), false);
});

test('explicit sourceFormat resolves a dual-source directory', async (t) => {
  const root = await copyFixture(t, 'dual-source');
  const result = createCaseSetManifest({
    sourceRoot: root,
    sourceFormat: 'yaml',
  });

  assert.equal(result.manifest['source_format'], 'yaml');
  assert.equal(result.manifest['case_count'], 1);
});

test('empty directory raises ValueError', async (t) => {
  const root = await copyFixture(t, 'empty');
  assert.throws(
    () => createCaseSetManifest({ sourceRoot: root }),
    (error) => {
      assert.ok(error instanceof ValueError, String(error));
      assert.match(String((error as Error).message), /未找到用例源文件/);
      return true;
    },
  );
});

test('explicit sourceFormat without matching files raises ValueError', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  assert.throws(
    () => createCaseSetManifest({ sourceRoot: root, sourceFormat: 'json' }),
    (error) => {
      assert.ok(error instanceof ValueError, String(error));
      assert.match(String((error as Error).message), /没有 json 用例文件/);
      return true;
    },
  );
  assert.equal(existsSync(manifestPath(root)), false);
});

test('existing manifest with a different format conflicts', async (t) => {
  const root = await copyFixture(t, 'manifest-conflict');
  expectThrowCode(
    () => createCaseSetManifest({ sourceRoot: root }),
    'E_MANIFEST_CONFLICT',
  );
});

test('apply: false computes but does not write the manifest', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  const result = createCaseSetManifest({ sourceRoot: root, apply: false });

  assert.equal(result.manifest['source_format'], 'yaml');
  assert.equal(result.manifestPath, manifestPath(root));
  assert.equal(existsSync(result.manifestPath), false);
});

test('manifest is deterministic and idempotent', async (t) => {
  const root = await copyFixture(t, 'yaml-only');

  const first = createCaseSetManifest({ sourceRoot: root, apply: false });
  const second = createCaseSetManifest({ sourceRoot: root, apply: false });
  assert.deepEqual(
    withoutCreatedAt(first.manifest),
    withoutCreatedAt(second.manifest),
  );
  assert.equal(first.manifest['content_hash'], second.manifest['content_hash']);

  // 写入后再次创建：读取到匹配的现有清单并原子覆盖，哈希不变。
  const written = createCaseSetManifest({ sourceRoot: root });
  const again = createCaseSetManifest({ sourceRoot: root });
  assert.equal(written.manifestPath, again.manifestPath);
  assert.equal(
    written.manifest['content_hash'],
    again.manifest['content_hash'],
  );
  assert.equal(existsSync(join(root, 'case-set-manifest.yaml')), false);
});

test('validate accepts a good manifest', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  createCaseSetManifest({ sourceRoot: root });

  const result = validateCaseSetManifest(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.manifestPath, manifestPath(root));
});

test('validate reports case_count mismatch', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  createCaseSetManifest({ sourceRoot: root });
  const path = manifestPath(root);
  const data = (await readJson(path)) as Record<string, unknown>;
  data['case_count'] = 99;
  await writeFile(path, JSON.stringify(data, null, 2) + '\n', 'utf8');

  const result = validateCaseSetManifest(root);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('case_count')));
});

test('validate reports dual source case files', async (t) => {
  const root = await copyFixture(t, 'dual-source');
  await writeFile(
    manifestPath(root),
    JSON.stringify(
      {
        artifact_type: 'case_set_manifest',
        source_format: 'yaml',
        source_root: '.',
        schema_version: '2.0',
        case_count: 1,
        created_by: 'case-set-manifest',
        created_at: '2026-01-01T00:00:00Z',
        content_hash:
          'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const result = validateCaseSetManifest(root);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes('E_DUAL_SOURCE')),
    result.errors.join('; '),
  );
});

test('validate reports a missing manifest without throwing', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  const result = validateCaseSetManifest(root);

  assert.equal(result.ok, false);
  assert.equal(result.manifestPath, null);
  assert.ok(result.errors.some((error) => error.includes('未找到用例集清单')));
});

test('validate warns for unknown keys, empty case_count, and missing hash', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  await writeFile(
    manifestPath(root),
    JSON.stringify(
      {
        artifact_type: 'case_set_manifest',
        source_format: 'yaml',
        source_root: '.',
        schema_version: '2.0',
        created_by: 'case-set-manifest',
        created_at: '2026-01-01T00:00:00Z',
        extra_field: true,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const result = validateCaseSetManifest(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.ok(result.warnings.some((warning) => warning.includes('case_count')));
  assert.ok(result.warnings.some((warning) => warning.includes('content_hash')));
  assert.ok(result.warnings.some((warning) => warning.includes('extra_field')));
});

test('manifest satisfies the JSON schema', async (t) => {
  const root = await copyFixture(t, 'yaml-only');
  const result = createCaseSetManifest({ sourceRoot: root });

  const schemaPath = join(SCHEMAS, 'case-set-manifest.schema.json');
  assert.deepEqual(validateArtifact(result.manifest, schemaPath, SCHEMAS), []);

  const onDisk = await readJson(result.manifestPath);
  assert.deepEqual(validateArtifact(onDisk, schemaPath, SCHEMAS), []);
});
