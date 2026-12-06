import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { appendFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { evaluateSample } from '../../../evaluation/run_golden_eval.js';
import { loadJson, sha256File } from '../common.js';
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

test('golden eval anchors code files to the sealed baseline manifest', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  const relative = 'tests/orders/test_tc_auto_001.py';
  const codeFile = join(copy, 'workspace', 'code', relative);
  await appendFile(codeFile, '\n# coordinated tamper\n', 'utf8');

  // 协同篡改：代码文件与 code-manifest 的 content_hash 一起改，单看清单会
  // 自洽，只有与封存基线比对才能发现。
  const manifestPath = join(copy, 'artifacts', 'code-manifest.json');
  const manifest = loadJson(manifestPath) as Dict;
  const entry = (manifest['artifacts'] as Dict[]).find(
    (item) => item['path'] === relative,
  );
  assert.ok(entry, 'fixture must contain the tampered code artifact');
  entry['content_hash'] = sha256File(codeFile);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const result = evaluateSample('AUTO-001', copy, THRESHOLDS, 'automation');
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).includes(
      `baseline code hash mismatch: ${relative}`,
    ),
    (result['errors'] as string[]).join('; '),
  );
});

test('golden eval rejects an artifact that no longer matches the sealed baseline', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  // 改写封存基线登记过的产物（追加空白，JSON 仍合法）：
  // 评估必须以 baseline.files[] 为依据阻断，而不是只看各产物自报哈希。
  const artifact = 'artifacts/execution-report-ir.json';
  await appendFile(join(copy, artifact), '\n', 'utf8');

  const result = evaluateSample('AUTO-001', copy, THRESHOLDS, 'automation');
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).includes(
      `baseline file hash mismatch: ${artifact}`,
    ),
    (result['errors'] as string[]).join('; '),
  );
});

test('golden eval contains code-manifest paths and code_root', async (t) => {
  for (const mutate of [
    {
      label: 'artifact path',
      mutate: (manifest: Dict) => {
        (manifest['artifacts'] as Dict[])[0]['path'] = '../escape.py';
      },
      expected: 'code-manifest path escapes code root',
    },
    {
      label: 'code_root',
      mutate: (manifest: Dict) => {
        manifest['code_root'] = '../outside';
      },
      expected: 'code_root escapes run dir',
    },
  ] as const) {
    const dir = await tempDir(t);
    const copy = join(dir.path, 'AUTO-001');
    await cp(REFERENCE, copy, { recursive: true });
    const manifestPath = join(copy, 'artifacts', 'code-manifest.json');
    const manifest = loadJson(manifestPath) as Dict;
    mutate.mutate(manifest);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    const result = evaluateSample('AUTO-001', copy, THRESHOLDS, 'automation');
    assert.equal(result['status'], 'fail', mutate.label);
    assert.ok(
      (result['errors'] as string[]).some((error) =>
        error.includes(mutate.expected),
      ),
      `${mutate.label}: ${(result['errors'] as string[]).join('; ')}`,
    );
  }
});

test('golden eval requires the sealed baseline manifest', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });
  rmSync(join(copy, 'automation-baseline-manifest.json'));

  const result = evaluateSample('AUTO-001', copy, THRESHOLDS, 'automation');
  assert.equal(result['status'], 'fail');
  assert.ok(
    (result['errors'] as string[]).includes(
      'missing automation-baseline-manifest.json',
    ),
    (result['errors'] as string[]).join('; '),
  );
});
