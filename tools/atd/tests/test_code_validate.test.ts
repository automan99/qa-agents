import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { checkAutomationCodeGate, validateCode } from '../code_validate.js';
import { sha256File } from '../common.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

const FIXTURES = repoPath('tools', 'atd', 'tests', 'fixtures', 'automation', 'code');
const SCHEMAS = repoPath('schemas');

interface FixtureEntry {
  fixture: string;
  dest: string;
}

interface RunHandle {
  runDir: string;
  codeRoot: string;
  artifacts: Array<{ path: string; content_hash: string }>;
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function writeManifest(
  runDir: string,
  artifacts: Array<Record<string, unknown>>,
): Promise<void> {
  await writeJsonFile(join(runDir, 'artifacts', 'code-manifest.json'), {
    artifact_type: 'code_manifest',
    artifacts,
  });
}

async function buildRun(t: TestContext, entries: FixtureEntry[]): Promise<RunHandle> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const codeRoot = join(runDir, 'workspace', 'code');
  const artifacts: Array<{ path: string; content_hash: string }> = [];

  for (const entry of entries) {
    const destination = join(codeRoot, entry.dest);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(FIXTURES, entry.fixture), destination);
    artifacts.push({ path: entry.dest, content_hash: await sha256File(destination) });
  }

  await writeManifest(runDir, artifacts);
  return { runDir, codeRoot, artifacts };
}

const SCAFFOLD: FixtureEntry[] = [
  { fixture: join('scaffold', 'test_create_order.py'), dest: join('tests', 'order', 'test_create_order.py') },
  { fixture: join('scaffold', 'conftest.py'), dest: 'conftest.py' },
];

function blockersMatching(blockers: string[], needle: string): string[] {
  return blockers.filter((item) => item.includes(needle));
}

test('valid scaffold passes and writes a pass report', async (t) => {
  const run = await buildRun(t, SCAFFOLD);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.report['status'], 'pass');
  assert.equal(result.report['artifact_type'], 'code_validation_report');

  const files = result.report['files'] as Array<Record<string, unknown>>;
  assert.equal(files.length, 2);
  assert.ok(files.every((file) => file['status'] === 'pass'));

  const onDisk = JSON.parse(await readFile(result.reportPath, 'utf8')) as Record<string, unknown>;
  assert.equal(onDisk['status'], 'pass');
  assert.equal(onDisk['content_hash'], result.report['content_hash']);

  const again = validateCode({ runDir: run.runDir });
  assert.equal(again.report['content_hash'], result.report['content_hash']);
});

test('hash mismatch is a blocker', async (t) => {
  const run = await buildRun(t, SCAFFOLD);
  await writeManifest(
    run.runDir,
    run.artifacts.map((artifact) => ({
      path: artifact.path,
      content_hash: 'sha256:' + '0'.repeat(64),
    })),
  );

  const result = validateCode({ runDir: run.runDir });
  assert.equal(result.status, 'fail');
  assert.equal(blockersMatching(result.blockers, 'hash_mismatch').length, 2);
});

test('unbalanced parentheses are a blocker', async (t) => {
  const run = await buildRun(t, [
    { fixture: join('unbalanced', 'test_unbalanced.py'), dest: join('tests', 'test_unbalanced.py') },
  ]);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((item) => item.startsWith('unbalanced_brackets:')));
});

test('test function without @case decorator is a blocker', async (t) => {
  const run = await buildRun(t, [
    { fixture: join('no_decorator', 'test_no_decorator.py'), dest: join('tests', 'test_no_decorator.py') },
  ]);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((item) => item.startsWith('missing_case_decorator:')));
});

test('dangerous calls are blockers', async (t) => {
  const run = await buildRun(t, [
    { fixture: join('dangerous', 'test_dangerous.py'), dest: join('tests', 'test_dangerous.py') },
  ]);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((item) => item.includes(' os.system')));
  assert.ok(result.blockers.some((item) => item.includes(' subprocess.')));
  assert.ok(result.blockers.some((item) => item.includes(' eval(')));
  assert.ok(result.blockers.some((item) => item.includes(' exec(')));
});

test('hardcoded password literal is a blocker', async (t) => {
  const run = await buildRun(t, [
    {
      fixture: join('hardcoded_secret', 'test_hardcoded_secret.py'),
      dest: join('tests', 'test_hardcoded_secret.py'),
    },
  ]);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((item) => item.includes('hardcoded_credential') && item.includes('password')));
});

test('pytest.skip requires a non-empty string reason', async (t) => {
  const bad = await buildRun(t, [
    {
      fixture: join('skip_without_reason', 'test_skip_without_reason.py'),
      dest: join('tests', 'test_skip_without_reason.py'),
    },
  ]);
  const badResult = validateCode({ runDir: bad.runDir });
  assert.equal(badResult.status, 'fail');
  assert.equal(blockersMatching(badResult.blockers, 'skip_without_reason').length, 2);

  const good = await buildRun(t, SCAFFOLD);
  const goodResult = validateCode({ runDir: good.runDir });
  assert.equal(goodResult.status, 'pass');
  assert.equal(blockersMatching(goodResult.blockers, 'skip_without_reason').length, 0);
});

test('trivial asserts are blockers', async (t) => {
  const run = await buildRun(t, [
    { fixture: join('trivial_assert', 'test_trivial_assert.py'), dest: join('tests', 'test_trivial_assert.py') },
  ]);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'fail');
  assert.equal(blockersMatching(result.blockers, 'trivial_assert').length, 3);
});

test('a test body with only pass is a blocker', async (t) => {
  const run = await buildRun(t, [
    { fixture: join('empty_body', 'test_empty_body.py'), dest: join('tests', 'test_empty_body.py') },
  ]);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((item) => item.startsWith('empty_test:')));
});

test('non-python artifacts only warn', async (t) => {
  const run = await buildRun(t, [
    { fixture: join('non_python', 'readme.txt'), dest: join('data', 'readme.txt') },
  ]);
  const result = validateCode({ runDir: run.runDir });

  assert.equal(result.status, 'pass');
  assert.ok(result.warnings.some((item) => item.startsWith('non_python_file:')));
});

test('E-G2 blocks a high-risk case that still contains a stub', async (t) => {
  const run = await buildRun(t, SCAFFOLD);
  await writeJsonFile(join(run.runDir, 'artifacts', 'test-case-ir.json'), {
    artifact_type: 'test_case_ir',
    test_cases: [
      { case_id: 'TC-ORDER-001', title: 'Create order', priority: 'P0', risk_level: 'HIGH' },
    ],
  });
  await writeJsonFile(join(run.runDir, 'artifacts', 'automation-plan-ir.json'), {
    artifact_type: 'automation_plan_ir',
    code_root: join('workspace', 'code'),
    items: [
      {
        case_id: 'TC-ORDER-001',
        code_artifact: join('tests', 'order', 'test_create_order.py'),
      },
    ],
  });

  const gate = checkAutomationCodeGate(run.runDir);
  assert.equal(gate.gate, 'E-G2');
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('high_risk_stub: TC-ORDER-001'));
  assert.equal(gate.warnings.includes('high_risk_stub: TC-ORDER-001'), false);
});

test('E-G2 only warns for a low-priority stub', async (t) => {
  const run = await buildRun(t, SCAFFOLD);
  await writeJsonFile(join(run.runDir, 'artifacts', 'test-case-ir.json'), {
    artifact_type: 'test_case_ir',
    test_cases: [{ case_id: 'TC-ORDER-001', title: 'Create order', priority: 'P3' }],
  });
  await writeJsonFile(join(run.runDir, 'artifacts', 'automation-plan-ir.json'), {
    artifact_type: 'automation_plan_ir',
    code_root: join('workspace', 'code'),
    items: [
      {
        case_id: 'TC-ORDER-001',
        code_artifact: join('tests', 'order', 'test_create_order.py'),
      },
    ],
  });

  const gate = checkAutomationCodeGate(run.runDir);
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
  assert.ok(gate.warnings.includes('low_priority_stub: TC-ORDER-001'));
});

test('report validates against code-validation-report schema', async (t) => {
  const run = await buildRun(t, [
    { fixture: join('unbalanced', 'test_unbalanced.py'), dest: join('tests', 'test_unbalanced.py') },
  ]);
  const result = validateCode({ runDir: run.runDir });
  const errors = validateArtifact(
    result.report,
    join(SCHEMAS, 'code-validation-report.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
});
