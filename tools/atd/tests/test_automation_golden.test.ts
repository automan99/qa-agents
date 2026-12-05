import assert from 'node:assert/strict';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath, runScript, tempDir } from './helpers.js';

const REFERENCE = repoPath(
  'evaluation',
  'golden-dataset',
  'reference',
  'AUTO-001',
);

type TestContext = { after: (fn: () => void | Promise<void>) => void };

async function copyReference(t: TestContext): Promise<string> {
  const tmp = await tempDir(t);
  const destination = join(tmp.path, 'AUTO-001');
  cpSync(REFERENCE, destination, { recursive: true });
  return destination;
}

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function runGolden(runDir: string) {
  return runScript('evaluation/run_automation_golden.ts', ['--run-dir', runDir]);
}

test('AUTO-001 golden reference passes every gate and threshold', async () => {
  const result = await runGolden(REFERENCE);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass');
  assert.deepEqual(report['errors'], []);
  for (const gate of ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5']) {
    assert.equal(report['gates'][gate]['status'], 'pass', gate);
  }
  assert.equal(report['coverage']['designed'], 1);
  assert.equal(report['coverage']['automated'], 1);
  assert.equal(report['coverage']['verified'], 1);
  assert.equal(report['flaky']['flaky'], 0);
});

test('golden runner rejects a drifted target file', async (t) => {
  const runDir = await copyReference(t);
  const target = join(runDir, 'target', 'tests', 'order', 'test_tc_1.py');
  writeFileSync(target, readFileSync(target, 'utf8') + '\n# drift\n', 'utf8');
  const result = await runGolden(runDir);
  assert.equal(result.status, 1);
  assert.notEqual(JSON.parse(result.stdout)['status'], 'pass');
});

test('golden runner rejects a corrupted code manifest hash', async (t) => {
  const runDir = await copyReference(t);
  const path = join(runDir, 'artifacts', 'code-manifest.json');
  const manifest = readJson(path);
  manifest['artifacts'][0]['content_hash'] = `sha256:${'0'.repeat(64)}`;
  writeJson(path, manifest);
  const result = await runGolden(runDir);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'fail');
  assert.ok(
    (report['errors'] as string[]).some((error) => /code-manifest|E-G2/.test(error)),
    JSON.stringify(report['errors']),
  );
});

test('golden runner rejects a missing gate file', async (t) => {
  const runDir = await copyReference(t);
  rmSync(join(runDir, 'gates', 'E-G2.json'));
  const result = await runGolden(runDir);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'fail');
  assert.ok(
    (report['errors'] as string[]).includes('gate_file_missing: E-G2'),
    JSON.stringify(report['errors']),
  );
});

function runRegenerate(args: string[]) {
  return runScript('evaluation/regenerate_automation_reference.ts', args);
}

test('regenerate_automation_reference --check reports no drift', async () => {
  const result = await runRegenerate(['--check']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass');
  assert.deepEqual(report['drift'], []);
});

test('regenerate_automation_reference --check detects drifted hashes', async (t) => {
  const runDir = await copyReference(t);
  const path = join(runDir, 'artifacts', 'code-manifest.json');
  const manifest = readJson(path);
  manifest['artifacts'][0]['content_hash'] = `sha256:${'0'.repeat(64)}`;
  writeJson(path, manifest);
  const result = await runRegenerate(['--check', '--run-dir', runDir]);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'fail');
  assert.ok(
    (report['drift'] as Array<{ path: string }>).some(
      (drift) => drift.path === 'artifacts/code-manifest.json/artifacts/0/content_hash',
    ),
    JSON.stringify(report['drift']),
  );
});
