import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { appendFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { buildAutomationGolden } from '../../../evaluation/build_automation_golden.js';
import { repoPath, runScript, tempDir } from './helpers.js';

type Dict = Record<string, any>;

const REFERENCE = repoPath(
  'evaluation',
  'golden-dataset',
  'automation',
  'reference',
  'AUTO-001',
);

test('conformance passes a freshly generated contract reference', async (t) => {
  const dir = await tempDir(t);
  buildAutomationGolden(dir.path);

  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    dir.path,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout) as Dict;
  assert.deepEqual(report['problems'], []);
});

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

test('conformance rejects an automation run with no recorded E-G5', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  rmSync(join(copy, 'gates', 'E-G5.json'));
  const runPath = join(copy, 'run.json');
  const run = JSON.parse(readFileSync(runPath, 'utf8')) as Dict;
  delete run['gates']['E-G5'];
  writeFileSync(runPath, JSON.stringify(run, null, 2) + '\n', 'utf8');

  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.notEqual(result.status, 0);
  const report = JSON.parse(result.stdout) as Dict;
  assert.ok(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('E-G5 not pass'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('conformance rejects an automation run whose E-G5 gate failed', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  const gatePath = join(copy, 'gates', 'E-G5.json');
  const gate = JSON.parse(readFileSync(gatePath, 'utf8')) as Dict;
  gate['status'] = 'fail';
  writeFileSync(gatePath, JSON.stringify(gate, null, 2) + '\n', 'utf8');
  const runPath = join(copy, 'run.json');
  const run = JSON.parse(readFileSync(runPath, 'utf8')) as Dict;
  run['gates']['E-G5'] = 'fail';
  writeFileSync(runPath, JSON.stringify(run, null, 2) + '\n', 'utf8');

  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.notEqual(result.status, 0);
  const report = JSON.parse(result.stdout) as Dict;
  assert.ok(
    (report['problems'] as string[]).some((problem) =>
      problem.includes('E-G5 not pass'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('conformance rejects an empty baseline files list', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  const baselinePath = join(copy, 'automation-baseline-manifest.json');
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Dict;
  baseline['files'] = [];
  writeFileSync(
    baselinePath,
    JSON.stringify(baseline, null, 2) + '\n',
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
      problem.includes('files[] is empty'),
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('conformance contains code-manifest paths and code_root', async (t) => {
  for (const mutate of [
    {
      label: 'artifact path',
      mutate: (manifest: Dict) => {
        (manifest['artifacts'] as Dict[])[0]['path'] = '../escape.py';
      },
      expected: 'automation: code-manifest path escapes code root',
    },
    {
      label: 'code_root',
      mutate: (manifest: Dict) => {
        manifest['code_root'] = '../outside';
      },
      expected: 'automation: code_root escapes run dir',
    },
  ] as const) {
    const dir = await tempDir(t);
    const copy = join(dir.path, 'AUTO-001');
    await cp(REFERENCE, copy, { recursive: true });
    const manifestPath = join(copy, 'artifacts', 'code-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Dict;
    mutate.mutate(manifest);
    writeFileSync(
      manifestPath,
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8',
    );

    const result = await runScript('conformance/run_conformance.ts', [
      '--run-dir',
      copy,
    ]);
    assert.notEqual(result.status, 0, mutate.label);
    const report = JSON.parse(result.stdout) as Dict;
    assert.ok(
      (report['problems'] as string[]).some((problem) =>
        problem.includes(mutate.expected),
      ),
      `${mutate.label}: ${(report['problems'] as string[]).join('; ')}`,
    );
  }
});

test('conformance rejects a tampered baseline code_files entry', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });

  const baselinePath = join(copy, 'automation-baseline-manifest.json');
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Dict;
  const entry = (baseline['code_files'] as Dict[])[0];
  assert.ok(entry, 'fixture must record code_files entries');
  const relative = String(entry['path']);
  entry['sha256'] = `sha256:${'0'.repeat(64)}`;
  writeFileSync(
    baselinePath,
    JSON.stringify(baseline, null, 2) + '\n',
    'utf8',
  );

  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.notEqual(result.status, 0);
  const report = JSON.parse(result.stdout) as Dict;
  assert.ok(
    (report['problems'] as string[]).includes(
      `automation: baseline code hash mismatch: ${relative}`,
    ),
    (report['problems'] as string[]).join('; '),
  );
});

function sha256File(path: string): string {
  return `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
}

test('conformance verifies publish record target hashes when present', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });
  const targetRoot = join(dir.path, 'target');
  await cp(join(REFERENCE, 'workspace', 'code'), targetRoot, {
    recursive: true,
  });
  const relative = 'tests/orders/test_tc_auto_001.py';
  const targetPath = join(targetRoot, relative);
  const hash = sha256File(targetPath);
  const record = {
    artifact_type: 'publish_record',
    schema_version: '1.0',
    run_id: 'AUTO-001',
    baseline_id: 'AUTO-001',
    target_root: targetRoot,
    published_at: '2026-12-06T00:00:00Z',
    published_by: 'test',
    status: 'published',
    dry_run: false,
    files: [
      {
        source: targetPath,
        target: targetPath,
        source_hash: hash,
        target_hash: hash,
        action: 'copied',
      },
    ],
  };
  const recordPath = join(copy, 'artifacts', 'publish-record.json');
  writeFileSync(recordPath, JSON.stringify(record, null, 2) + '\n', 'utf8');

  const passing = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.equal(passing.status, 0, passing.stdout + passing.stderr);
  assert.deepEqual((JSON.parse(passing.stdout) as Dict)['problems'], []);

  record.files[0].target_hash = `sha256:${'0'.repeat(64)}`;
  writeFileSync(recordPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  const failing = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.notEqual(failing.status, 0);
  const report = JSON.parse(failing.stdout) as Dict;
  assert.ok(
    (report['problems'] as string[]).includes(
      `automation: publish target hash mismatch: ${targetPath}`,
    ),
    (report['problems'] as string[]).join('; '),
  );
});

test('conformance checks planned keywords are implemented', async (t) => {
  const dir = await tempDir(t);
  const copy = join(dir.path, 'AUTO-001');
  await cp(REFERENCE, copy, { recursive: true });
  const planPath = join(copy, 'artifacts', 'automation-plan-ir.json');
  const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Dict;
  assert.ok(Array.isArray(plan['items']) && plan['items'].length > 0);
  plan['items'][0]['keyword_ids'] = ['KW-missing'];
  writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n', 'utf8');

  const result = await runScript('conformance/run_conformance.ts', [
    '--run-dir',
    copy,
  ]);
  assert.notEqual(result.status, 0);
  const report = JSON.parse(result.stdout) as Dict;
  assert.ok(
    (report['problems'] as string[]).includes(
      'automation: planned keyword missing: KW-missing',
    ),
    (report['problems'] as string[]).join('; '),
  );
});
