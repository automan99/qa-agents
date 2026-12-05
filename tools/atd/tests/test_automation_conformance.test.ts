import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  runAutomationInvariants,
  type AutomationInvariantResult,
} from '../../../conformance/automation_invariants.js';
import { repoPath, tempDir } from './helpers.js';

const REFERENCE = repoPath(
  'evaluation',
  'golden-dataset',
  'reference',
  'AUTO-001',
);

type TestContext = { after: (fn: () => void | Promise<void>) => void };
type Dict = Record<string, any>;

async function copyReference(t: TestContext): Promise<string> {
  const tmp = await tempDir(t);
  const destination = join(tmp.path, 'AUTO-001');
  cpSync(REFERENCE, destination, { recursive: true });
  return destination;
}

function readJson(path: string): Dict {
  return JSON.parse(readFileSync(path, 'utf8')) as Dict;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function findResult(
  results: AutomationInvariantResult[],
  name: string,
): AutomationInvariantResult {
  const match = results.find((item) => item.name === name);
  assert.ok(match, `missing invariant ${name}`);
  return match as AutomationInvariantResult;
}

test('AUTO-001 satisfies every automation invariant', () => {
  const results = runAutomationInvariants(REFERENCE);
  assert.equal(results.length, 8);
  for (const item of results) {
    assert.equal(item.status, 'pass', `${item.name}: ${item.detail}`);
  }
});

test('each mutation breaks its corresponding invariant', async (t) => {
  const mutations: Array<{
    label: string;
    invariant: string;
    mutate: (runDir: string) => void;
  }> = [
    {
      label: 'code artifact hash',
      invariant: 'code-manifest-hashes',
      mutate: (runDir) => {
        const path = join(runDir, 'artifacts', 'code-manifest.json');
        const manifest = readJson(path);
        manifest['artifacts'][0]['content_hash'] = `sha256:${'0'.repeat(64)}`;
        writeJson(path, manifest);
      },
    },
    {
      label: 'execution code manifest hash',
      invariant: 'execution-code-manifest-hash',
      mutate: (runDir) => {
        const path = join(runDir, 'artifacts', 'execution-report-ir.json');
        const report = readJson(path);
        report['runs'][0]['code_manifest_hash'] = `sha256:${'1'.repeat(64)}`;
        writeJson(path, report);
      },
    },
    {
      label: 'review input manifest hash',
      invariant: 'review-input-manifest-hash',
      mutate: (runDir) => {
        const path = join(runDir, 'artifacts', 'automation-review-report.json');
        const report = readJson(path);
        report['input_manifest_hash'] = `sha256:${'2'.repeat(64)}`;
        writeJson(path, report);
      },
    },
    {
      label: 'published target file',
      invariant: 'publish-target-hashes',
      mutate: (runDir) => {
        const target = join(runDir, 'target', 'tests', 'order', 'test_tc_1.py');
        writeFileSync(target, readFileSync(target, 'utf8') + '\n# drift\n', 'utf8');
      },
    },
    {
      label: 'baseline publish record hash',
      invariant: 'automation-baseline-binding',
      mutate: (runDir) => {
        const path = join(runDir, 'artifacts', 'automation-baseline-ir.json');
        const baseline = readJson(path);
        baseline['publish_record_hash'] = `sha256:${'3'.repeat(64)}`;
        writeJson(path, baseline);
      },
    },
    {
      label: 'planned keyword status',
      invariant: 'planned-keywords-implemented',
      mutate: (runDir) => {
        const path = join(runDir, 'artifacts', 'keyword-ir.json');
        const keywordIr = readJson(path);
        keywordIr['keywords'][0]['status'] = 'scaffolded';
        writeJson(path, keywordIr);
      },
    },
  ];

  for (const mutation of mutations) {
    const runDir = await copyReference(t);
    mutation.mutate(runDir);
    const target = findResult(runAutomationInvariants(runDir), mutation.invariant);
    assert.equal(
      target.status,
      'fail',
      `${mutation.label} should fail ${mutation.invariant}: ${target.detail}`,
    );
  }
});

test('invariants and static golden never spawn; pytest runner is isolated', () => {
  for (const source of [
    repoPath('evaluation', 'run_automation_golden.ts'),
    repoPath('conformance', 'automation_invariants.ts'),
  ]) {
    const text = readFileSync(source, 'utf8');
    assert.doesNotMatch(text, /child_process/);
    assert.doesNotMatch(text, /\bspawn(Sync)?\s*\(/);
    assert.doesNotMatch(text, /\bexec(File|Sync)?\s*\(/);
  }
  const invariants = readFileSync(
    repoPath('conformance', 'automation_invariants.ts'),
    'utf8',
  );
  assert.doesNotMatch(invariants, /\bpython3?\b/);

  const runner = readFileSync(
    repoPath('evaluation', 'automation_pytest_runner.ts'),
    'utf8',
  );
  assert.match(runner, /child_process/);
  assert.match(runner, /spawnSync/);
});
