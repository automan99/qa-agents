import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { appendFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { evaluateSample } from '../../../evaluation/run_golden_eval.js';
import { loadJson } from '../common.js';
import { repoPath, tempDir } from './helpers.js';

type Dict = Record<string, any>;

const REFERENCE = repoPath(
  'evaluation',
  'golden-dataset',
  'automation',
  'reference',
  'AUTO-001',
);
const THRESHOLDS = JSON.parse(
  readFileSync(repoPath('evaluation', 'thresholds.json'), 'utf8'),
) as Dict;

test('golden eval evaluates AUTO-001 with E-G1..E-G5', () => {
  const result = evaluateSample(
    'AUTO-001',
    REFERENCE,
    THRESHOLDS,
    'automation',
  );
  assert.equal(
    result['status'],
    'pass',
    (result['errors'] as string[]).join('; '),
  );
  assert.deepEqual(result['gates'], {
    'E-G1': 'pass',
    'E-G2': 'pass',
    'E-G3': 'pass',
    'E-G4': 'pass',
    'E-G5': 'pass',
  });
});

test('golden eval fails when a code hash is tampered', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  const codeFile = join(
    copy,
    'workspace',
    'code',
    'tests',
    'orders',
    'test_tc_auto_001.py',
  );
  await appendFile(codeFile, '\n# tampered after seal\n', 'utf8');

  const result = evaluateSample('AUTO-001', copy, THRESHOLDS, 'automation');
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) =>
      error.includes('hash mismatch'),
    ),
    (result['errors'] as string[]).join('; '),
  );
});

test('golden eval accepts contract scope with verified=0', () => {
  const coverage = loadJson(
    join(REFERENCE, 'artifacts', 'automation-coverage-ir.json'),
  ) as Dict;
  assert.equal(coverage['summary']['verified'], 0);
  assert.equal(coverage['assurance_open'], true);

  // contract 参考允许 verified=0：不得按 assurance 口径要求真实验证证据。
  const result = evaluateSample(
    'AUTO-001',
    REFERENCE,
    THRESHOLDS,
    'automation',
  );
  assert.equal(
    result['status'],
    'pass',
    (result['errors'] as string[]).join('; '),
  );
});

test('golden eval requires assurance_open for contract scope', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  const coveragePath = join(copy, 'artifacts', 'automation-coverage-ir.json');
  const coverage = loadJson(coveragePath) as Dict;
  coverage['assurance_open'] = false;
  writeFileSync(coveragePath, JSON.stringify(coverage, null, 2) + '\n', 'utf8');

  const result = evaluateSample('AUTO-001', copy, THRESHOLDS, 'automation');
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).some((error) =>
      error.includes('assurance_open'),
    ),
    (result['errors'] as string[]).join('; '),
  );
});
