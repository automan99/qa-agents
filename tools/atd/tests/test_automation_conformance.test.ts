import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { appendFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { repoPath, runScript, tempDir } from './helpers.js';

type Dict = Record<string, any>;

const REFERENCE = repoPath(
  'evaluation',
  'golden-dataset',
  'automation',
  'reference',
  'AUTO-001',
);

test('conformance passes the contract reference', async () => {
  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    REFERENCE,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout) as Dict;
  assert.deepEqual(report['problems'], []);
});

test('conformance rejects a tampered code hash', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  await appendFile(
    join(copy, 'workspace', 'code', 'tests', 'orders', 'test_tc_auto_001.py'),
    '\n# tampered after seal\n',
    'utf8',
  );

  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.notEqual(result.status, 0);
  const report = JSON.parse(result.stdout) as Dict;
  assert.ok(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('code hash mismatch'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('conformance rejects mock evidence counted as verified in assurance scope', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  const runPath = join(copy, 'run.json');
  const run = JSON.parse(readFileSync(runPath, 'utf8')) as Dict;
  run['assurance_scope'] = 'assurance';
  writeFileSync(runPath, JSON.stringify(run, null, 2) + '\n', 'utf8');

  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.notEqual(result.status, 0);
  const report = JSON.parse(result.stdout) as Dict;
  assert.ok(
    (report['problems'] as string[]).some(
      (problem) => problem.includes('mock') && problem.includes('assurance'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});
