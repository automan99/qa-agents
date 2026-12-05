import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  compareBaselineCases,
  compareBaselines,
  publishBaseline,
} from '../baseline.js';
import { tempDir } from './helpers.js';

type Obj = Record<string, any>;

test('publish creates immutable copy and manifest', async (t) => {
  const temp = await tempDir(t);
  const root = temp.path;
  const run = join(root, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'artifacts', 'a.json'),
    JSON.stringify({ artifact_type: 'test_case_ir', status: 'draft' }),
    'utf8',
  );
  const baseline = publishBaseline(run, join(root, 'baseline'));
  const published = JSON.parse(
    readFileSync(join(baseline, 'artifacts', 'a.json'), 'utf8'),
  );
  assert.equal(published['status'], 'published');
  const manifest = JSON.parse(
    readFileSync(join(baseline, 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest['files'].length, 1);
  assert.ok('sha256' in manifest['files'][0]);
});

test('publish requires passing gate', async (t) => {
  const temp = await tempDir(t);
  const root = temp.path;
  const run = join(root, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  mkdirSync(join(run, 'gates'));
  writeFileSync(
    join(run, 'gates', 'C-G4.json'),
    JSON.stringify({ status: 'fail' }),
    'utf8',
  );
  assert.throws(() => publishBaseline(run, join(root, 'baseline'), 'C-G4'), {
    name: 'ValueError',
  });
});

test('publish marks artifacts published with passing gate', async (t) => {
  const temp = await tempDir(t);
  const root = temp.path;
  const run = join(root, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  mkdirSync(join(run, 'gates'));
  writeFileSync(
    join(run, 'gates', 'C-G4.json'),
    JSON.stringify({ status: 'pass' }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'a.json'),
    JSON.stringify({ artifact_type: 'test_case_ir', status: 'draft' }),
    'utf8',
  );
  const baseline = publishBaseline(run, join(root, 'baseline'), 'C-G4');
  const published = JSON.parse(
    readFileSync(join(baseline, 'artifacts', 'a.json'), 'utf8'),
  );
  assert.equal(published['status'], 'published');
});

test('publish refuses overwrite', async (t) => {
  const temp = await tempDir(t);
  const root = temp.path;
  const run = join(root, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  publishBaseline(run, join(root, 'baseline'));
  assert.throws(() => publishBaseline(run, join(root, 'baseline')), {
    name: 'FileExistsError',
  });
});

test('compare baselines', async (t) => {
  const temp = await tempDir(t);
  const root = temp.path;
  const oldRoot = join(root, 'old');
  const newRoot = join(root, 'new');
  for (const target of [oldRoot, newRoot]) {
    mkdirSync(join(target, 'artifacts'), { recursive: true });
  }
  writeFileSync(join(oldRoot, 'artifacts', 'same.json'), 'same', 'utf8');
  writeFileSync(join(newRoot, 'artifacts', 'same.json'), 'same', 'utf8');
  writeFileSync(join(oldRoot, 'artifacts', 'modified.json'), 'old', 'utf8');
  writeFileSync(join(newRoot, 'artifacts', 'modified.json'), 'new', 'utf8');
  writeFileSync(join(oldRoot, 'artifacts', 'removed.json'), 'gone', 'utf8');
  writeFileSync(join(newRoot, 'artifacts', 'added.json'), 'new', 'utf8');

  const result = compareBaselines(oldRoot, newRoot);
  assert.deepEqual(result['unchanged'], ['artifacts/same.json']);
  assert.deepEqual(result['modified'], ['artifacts/modified.json']);
  assert.deepEqual(result['removed'], ['artifacts/removed.json']);
  assert.deepEqual(result['added'], ['artifacts/added.json']);
});

test('compare baseline cases per case', async (t) => {
  const temp = await tempDir(t);
  const root = temp.path;
  const oldRoot = join(root, 'old');
  const newRoot = join(root, 'new');
  const fixtures: Array<[string, Obj[]]> = [
    [
      oldRoot,
      [
        { case_id: 'TC-1', title: 'same' },
        { case_id: 'TC-2', title: 'old' },
        { case_id: 'TC-3', title: 'removed' },
      ],
    ],
    [
      newRoot,
      [
        { case_id: 'TC-1', title: 'same' },
        { case_id: 'TC-2', title: 'new' },
        { case_id: 'TC-4', title: 'added' },
      ],
    ],
  ];
  for (const [target, cases] of fixtures) {
    mkdirSync(join(target, 'artifacts'), { recursive: true });
    writeFileSync(
      join(target, 'artifacts', 'test-case-ir.json'),
      JSON.stringify({ test_cases: cases }),
      'utf8',
    );
  }
  const result = compareBaselineCases(oldRoot, newRoot);
  assert.deepEqual(result['unchanged'], ['TC-1']);
  assert.deepEqual(result['modified'], ['TC-2']);
  assert.deepEqual(result['removed'], ['TC-3']);
  assert.deepEqual(result['added'], ['TC-4']);
});
