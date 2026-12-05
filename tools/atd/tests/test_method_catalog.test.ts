import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import {
  MethodCatalogError,
  buildCatalog,
  renderCatalog,
} from '../method_catalog.js';
import { repoPath, tempDir } from './helpers.js';

type JsonObject = Record<string, unknown>;

const METHODS = repoPath('methods');

function frontmatter(path: string): JsonObject {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  return parseYaml(lines.slice(1, end).join('\n')) as JsonObject;
}

function writeMethod(
  root: string,
  group: string,
  methodId: string,
  fields: JsonObject,
): void {
  const directory = join(root, group, methodId);
  mkdirSync(directory, { recursive: true });
  const yaml = stringifyYaml(fields, { sortMapEntries: false });
  writeFileSync(
    join(directory, 'METHOD.md'),
    `---\n${yaml}---\n\n# ${String(fields['name'] ?? methodId)}\n`,
    'utf8',
  );
}

test('generated catalog matches committed file', () => {
  const generated = buildCatalog(METHODS);
  const committed = JSON.parse(
    readFileSync(join(METHODS, 'catalog.json'), 'utf8'),
  );
  assert.deepEqual(generated, committed);
});

test('every catalog method has matching source', () => {
  const catalog = JSON.parse(
    readFileSync(join(METHODS, 'catalog.json'), 'utf8'),
  ) as { methods: JsonObject[] };
  for (const method of catalog.methods) {
    const path = join(METHODS, String(method['group']), String(method['id']), 'METHOD.md');
    const data = frontmatter(path);
    assert.equal(data['id'], method['id']);
    assert.equal(data['group'], method['group']);
    assert.equal(data['name'], method['name']);
  }
});

test('guide files are not emitted as methods', () => {
  const catalog = buildCatalog(METHODS);
  const ids = new Set(
    (catalog['methods'] as JsonObject[]).map((method) => String(method['id'])),
  );
  assert.ok(!ids.has('exception'));
  assert.ok(
    (() => {
      try {
        readFileSync(join(METHODS, 'functional', 'exception', 'METHOD.md'));
        return true;
      } catch {
        return false;
      }
    })(),
  );
});

test('method order is preserved', () => {
  const catalog = JSON.parse(
    readFileSync(join(METHODS, 'catalog.json'), 'utf8'),
  ) as { methods: JsonObject[] };
  assert.deepEqual(
    (buildCatalog(METHODS)['methods'] as JsonObject[]).map((method) => method['id']),
    catalog.methods.map((method) => method['id']),
  );
});

test('render is deterministic', () => {
  const catalog = buildCatalog(METHODS);
  assert.equal(renderCatalog(catalog), renderCatalog(catalog));
  assert.ok(renderCatalog(catalog).endsWith('\n'));
});

test('missing frontmatter is rejected', async (t) => {
  const dir = await tempDir(t);
  const directory = join(dir.path, 'functional', 'no-frontmatter');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'METHOD.md'), '# 没有 frontmatter\n', 'utf8');
  assert.throws(() => buildCatalog(dir.path), MethodCatalogError);
});

test('missing required field is rejected', async (t) => {
  const dir = await tempDir(t);
  writeMethod(dir.path, 'functional', 'example', {
    id: 'example',
    group: 'functional',
    name: '示例',
  });
  assert.throws(() => buildCatalog(dir.path), MethodCatalogError);
});

test('duplicate method ids are rejected', async (t) => {
  const dir = await tempDir(t);
  const fields = {
    id: 'example',
    group: 'functional',
    name: '示例',
    description: '说明',
    guidance: '指导',
    status: 'active',
  };
  writeMethod(dir.path, 'functional', 'example', fields);
  writeMethod(dir.path, 'data', 'example', { ...fields, group: 'data' });
  assert.throws(() => buildCatalog(dir.path), MethodCatalogError);
});

test('id must match directory name', async (t) => {
  const dir = await tempDir(t);
  writeMethod(dir.path, 'functional', 'directory-name', {
    id: 'different-id',
    group: 'functional',
    name: '示例',
    description: '说明',
    guidance: '指导',
    status: 'active',
  });
  assert.throws(() => buildCatalog(dir.path), MethodCatalogError);
});

test('group must match directory', async (t) => {
  const dir = await tempDir(t);
  writeMethod(dir.path, 'functional', 'example', {
    id: 'example',
    group: 'data',
    name: '示例',
    description: '说明',
    guidance: '指导',
    status: 'active',
  });
  assert.throws(() => buildCatalog(dir.path), MethodCatalogError);
});
