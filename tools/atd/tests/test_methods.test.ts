import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  buildMethodSelection,
  loadCatalog,
  selectMethods,
} from '../methods.js';
import { validateArtifact } from '../validate.js';
import { repoPath, runCli, tempDir } from './helpers.js';

type JsonObject = Record<string, unknown>;

const CLI = repoPath('tools', 'atd', 'cli.ts');
const CLI_SKIP = existsSync(CLI) ? false : '依赖 W5 tools/atd/cli.ts';
const CATALOG = repoPath('methods', 'catalog.json');
const SCHEMAS = repoPath('schemas');

function selected(
  catalog: JsonObject,
  requirements: JsonObject[],
  hasHistory = false,
): Record<string, JsonObject> {
  const result = selectMethods(requirements, catalog, hasHistory);
  const methods = result['methods'] as JsonObject[];
  return Object.fromEntries(methods.map((item) => [String(item['id']), item]));
}

test('catalog is complete and unique', () => {
  const catalog = loadCatalog(CATALOG);
  const methods = catalog['methods'] as JsonObject[];
  assert.ok(methods.length >= 40);
  const ids = methods.map((method) => String(method['id']));
  assert.equal(ids.length, new Set(ids).size);
  for (const method of methods) {
    for (const field of ['id', 'name', 'group', 'guidance', 'signals', 'status']) {
      assert.ok(field in method, field);
    }
  }
});

test('boundary and exception requirement', () => {
  const catalog = loadCatalog(CATALOG);
  const methods = selected(catalog, [
    {
      id: 'REQ-1',
      priority: 'P0',
      boundaries: [{ min: 200 }],
      exceptions: ['invalid amount'],
      title: 'Minimum amount',
      description: 'amount below 200 is rejected',
    },
  ]);
  assert.ok('boundary-value' in methods);
  assert.ok('out-of-range' in methods);
  assert.ok('null' in methods);
});

test('performance without threshold requires info', () => {
  const catalog = loadCatalog(CATALOG);
  const methods = selected(catalog, [
    {
      id: 'REQ-1',
      priority: 'P1',
      title: 'Order search',
      description: '响应时间要快',
    },
  ]);
  assert.ok('performance' in methods);
  assert.ok(
    (methods['performance']['requires_info'] as string[]).includes(
      'performance_threshold',
    ),
  );
});

test('performance with threshold has no missing info', () => {
  const catalog = loadCatalog(CATALOG);
  const methods = selected(catalog, [
    {
      id: 'REQ-1',
      priority: 'P1',
      title: 'Order search',
      description: '响应时间不超过 200ms',
    },
  ]);
  assert.deepEqual(methods['performance']['requires_info'], []);
});

test('three inputs select pairwise', () => {
  const catalog = loadCatalog(CATALOG);
  const methods = selected(catalog, [
    {
      id: 'REQ-1',
      priority: 'P1',
      inputs: ['a', 'b', 'c'],
      title: 'Combination',
      description: 'multiple parameters',
    },
  ]);
  assert.ok('pairwise' in methods);
});

test('states select state transition', () => {
  const catalog = loadCatalog(CATALOG);
  const methods = selected(catalog, [
    {
      id: 'REQ-1',
      priority: 'P1',
      states: ['created', 'paid', 'cancelled'],
      title: 'Order state',
      description: 'state changes',
    },
  ]);
  assert.ok('state-transition' in methods);
});

test('history selects defect pattern', () => {
  const catalog = loadCatalog(CATALOG);
  const methods = selected(
    catalog,
    [{ id: 'REQ-1', priority: 'P1', title: 'Amount' }],
    true,
  );
  assert.ok('historical-defect-pattern' in methods);
});

test('build method selection seals a schema valid artifact', () => {
  const catalog = loadCatalog(CATALOG);
  const artifact = buildMethodSelection(
    [
      {
        id: 'REQ-1',
        priority: 'P0',
        boundaries: [{ min: 200 }],
        title: 'Minimum amount',
        description: 'amount',
      },
    ],
    catalog,
    false,
  );
  assert.equal(artifact['artifact_type'], 'method_selection');
  assert.deepEqual(
    validateArtifact(
      artifact,
      join(SCHEMAS, 'method-selection.schema.json'),
      SCHEMAS,
    ),
    [],
  );
});

test('cli writes schema valid selection', { skip: CLI_SKIP }, async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1', task_id: 'R1' }),
  );
  writeFileSync(
    join(run, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({
      artifact_type: 'requirement_ir',
      requirements: [
        {
          id: 'REQ-1',
          priority: 'P0',
          boundaries: [{ min: 200 }],
          title: 'Minimum amount',
          description: 'amount',
        },
      ],
    }),
  );
  const out = join(run, 'artifacts', 'method-selection.json');
  const result = await runCli([
    'select-methods',
    '--run-dir', run,
    '--out', out,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(data['artifact_type'], 'method_selection');
  assert.deepEqual(
    validateArtifact(
      data,
      join(SCHEMAS, 'method-selection.schema.json'),
      SCHEMAS,
    ),
    [],
  );
});
