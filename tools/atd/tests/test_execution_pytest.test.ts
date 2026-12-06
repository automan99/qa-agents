import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  parseJunitXml,
  PytestLocalAdapter,
  type ProcessResult,
} from '../execution_pytest.js';
import type {
  ExecuteInput,
  ExecutionPlanItem,
  PreflightResult,
  RawExecutionResult,
} from '../execution_types.js';
import { repoPath, tempDir } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'execution',
);

type Runner = (
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
) => ProcessResult;

interface RecordedCall {
  command: string;
  args: string[];
}

interface RunnerOptions {
  pythonAvailable?: boolean;
  pytestAvailable?: boolean;
  junitFixture?: string | null;
  junitContent?: string | null;
  exitStatus?: number;
}

function makeRunner(options: RunnerOptions = {}): {
  run: Runner;
  calls: RecordedCall[];
} {
  const pythonAvailable = options.pythonAvailable ?? true;
  const pytestAvailable = options.pytestAvailable ?? true;
  const calls: RecordedCall[] = [];

  const run: Runner = (command, args) => {
    calls.push({ command, args });
    const isPythonVersion = args.length === 1 && args[0] === '--version';
    if (isPythonVersion) {
      return pythonAvailable
        ? { status: 0, stdout: 'Python 3.14.0\n', stderr: '' }
        : { status: 127, stdout: '', stderr: 'python3: command not found' };
    }
    const isPytestVersion =
      args[0] === '-m' && args[1] === 'pytest' && args[2] === '--version';
    if (isPytestVersion) {
      return pytestAvailable
        ? { status: 0, stdout: 'pytest 8.3.4\n', stderr: '' }
        : {
            status: 1,
            stdout: '',
            stderr: "/usr/bin/python3: No module named pytest",
          };
    }

    const junitArg = args.find((arg) => arg.startsWith('--junitxml='));
    if (junitArg && options.junitFixture) {
      const target = junitArg.slice('--junitxml='.length);
      copyFileSync(join(FIXTURES, options.junitFixture), target);
    }
    if (junitArg && options.junitContent !== null && options.junitContent !== undefined) {
      const target = junitArg.slice('--junitxml='.length);
      writeFileSync(target, options.junitContent, 'utf8');
    }
    return {
      status: options.exitStatus ?? 0,
      stdout: 'collected 4 items\n',
      stderr: '',
    };
  };

  return { run, calls };
}

function planItems(
  cases: Array<{ caseId: string; artifact: string }>,
): ExecutionPlanItem[] {
  return cases.map(({ caseId, artifact }) => ({
    case_id: caseId,
    code_artifact: artifact,
    env_type: 'common',
    testbed: null,
    scenes: ['common'],
    shard_id: '',
  }));
}

function executeInput(
  runDir: string,
  codeRoot: string,
  items: ExecutionPlanItem[],
): ExecuteInput {
  return { runDir, codeRoot, plan: { code_root: codeRoot, items } };
}

async function makeDirs(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<{ runDir: string; codeRoot: string }> {
  const dir = await tempDir(t);
  const runDir = dir.path;
  const codeRoot = join(runDir, 'workspace', 'code');
  mkdirSync(codeRoot, { recursive: true });
  return { runDir, codeRoot };
}

function resultByCase(result: RawExecutionResult, caseId: string) {
  const found = result.results.find((entry) => entry.case_id === caseId);
  assert.ok(found, `missing result for ${caseId}`);
  return found;
}

const PROFILE_VALID = join(FIXTURES, 'environment-profile-valid.json');
const PROFILE_INVALID = join(FIXTURES, 'environment-profile-invalid.json');
const PROFILE_FINGERPRINT = 'sha256:' + 'c'.repeat(64);

/** 清空指定环境变量，并在测试结束后恢复原值。 */
function clearEnv(
  t: { after: (fn: () => void | Promise<void>) => void },
  refs: string[],
): void {
  const saved = new Map<string, string | undefined>();
  for (const ref of refs) {
    saved.set(ref, process.env[ref]);
    delete process.env[ref];
  }
  t.after(() => {
    for (const [ref, value] of saved) {
      if (value === undefined) delete process.env[ref];
      else process.env[ref] = value;
    }
  });
}

function checksNamed(result: PreflightResult, name: string) {
  return result.checks.filter((entry) => entry.check === name);
}

function findCheck(result: PreflightResult, name: string) {
  const found = result.checks.find((entry) => entry.check === name);
  assert.ok(found, `missing check ${name}`);
  return found;
}

/* ------------------------------------------------------------------ */
/* Preflight                                                           */
/* ------------------------------------------------------------------ */

test('preflight fails closed when pytest is missing', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run } = makeRunner({ pytestAvailable: false });
  const adapter = new PytestLocalAdapter({ runProcess: run });

  const result = adapter.preflight({ runDir, codeRoot });

  assert.equal(result.status, 'fail');
  assert.deepEqual(result.blocking, ['pytest_not_available']);
  assert.equal(result.env_fingerprint, null);
  const pytestCheck = result.checks.find(
    (entry) => entry.check === 'pytest_available',
  );
  assert.ok(pytestCheck);
  assert.equal(pytestCheck.status, 'fail');
  assert.match(pytestCheck.detail, /No module named pytest/);
  const junitCheck = result.checks.find(
    (entry) => entry.check === 'junit_support',
  );
  assert.ok(junitCheck);
  assert.equal(junitCheck.status, 'skipped');
});

test('preflight without a profile derives a python/pytest fingerprint', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run } = makeRunner();
  const adapter = new PytestLocalAdapter({ runProcess: run });

  const first = adapter.preflight({ runDir, codeRoot });
  const second = adapter.preflight({ runDir, codeRoot });

  assert.equal(first.status, 'pass');
  assert.deepEqual(first.blocking, []);
  assert.equal(first.provider, 'pytest-local');
  assert.equal(first.provider_version, '1.0.0');
  assert.match(first.env_fingerprint ?? '', /^sha256:[a-f0-9]{64}$/);
  assert.equal(first.env_fingerprint, second.env_fingerprint);
  assert.deepEqual(
    first.checks.map((entry) => [entry.check, entry.status]),
    [
      ['python_available', 'pass'],
      ['pytest_available', 'pass'],
      ['code_root_exists', 'pass'],
      ['junit_support', 'pass'],
      ['environment_profile', 'skipped'],
    ],
  );
});

test('preflight reads the default environment profile artifact', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  clearEnv(t, ['ORDER_API_TOKEN', 'CS_TOKEN']);
  process.env['ORDER_API_TOKEN'] = 'present-in-env';
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  copyFileSync(
    PROFILE_VALID,
    join(runDir, 'artifacts', 'environment-profile-ir.json'),
  );
  const adapter = new PytestLocalAdapter({ runProcess: makeRunner().run });

  const result = adapter.preflight({ runDir, codeRoot });

  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blocking, []);
  assert.equal(result.env_fingerprint, PROFILE_FINGERPRINT);
  assert.equal(findCheck(result, 'environment_profile').status, 'pass');
  assert.equal(findCheck(result, 'default_env_type').status, 'pass');
  assert.equal(findCheck(result, 'executor_url').status, 'pass');

  const secretChecks = checksNamed(result, 'secret_ref');
  assert.equal(secretChecks.length, 2);
  const resolved = secretChecks.find((entry) =>
    entry.detail.includes('ORDER_API_TOKEN'),
  );
  assert.ok(resolved);
  assert.equal(resolved.status, 'pass');
  const unresolved = secretChecks.find((entry) =>
    entry.detail.includes('CS_TOKEN'),
  );
  assert.ok(unresolved);
  assert.equal(unresolved.status, 'skipped');
  assert.equal(unresolved.detail, 'secret ref not set: CS_TOKEN');
});

test('preflight honours an explicit environment profile path', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  clearEnv(t, ['ORDER_API_TOKEN', 'CS_TOKEN']);
  const adapter = new PytestLocalAdapter({ runProcess: makeRunner().run });

  const result = adapter.preflight({
    runDir,
    codeRoot,
    environmentProfilePath: PROFILE_VALID,
  });

  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blocking, []);
  assert.equal(result.env_fingerprint, PROFILE_FINGERPRINT);
});

test('preflight fails closed on an invalid environment profile', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const adapter = new PytestLocalAdapter({ runProcess: makeRunner().run });

  const result = adapter.preflight({
    runDir,
    codeRoot,
    environmentProfilePath: PROFILE_INVALID,
  });

  assert.equal(result.status, 'fail');
  assert.ok(result.blocking.includes('environment_profile_invalid'));
  assert.ok(result.blocking.includes('default_env_type_invalid'));
  assert.ok(result.blocking.includes('executor_url_invalid'));
  const profileCheck = findCheck(result, 'environment_profile');
  assert.equal(profileCheck.status, 'fail');
  assert.match(profileCheck.detail, /env_types/);
  assert.equal(findCheck(result, 'default_env_type').status, 'fail');
  assert.equal(findCheck(result, 'executor_url').status, 'fail');
  assert.equal(result.env_fingerprint, null);
});

test('preflight marks unset secret refs as skipped without blocking', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  clearEnv(t, ['ORDER_API_TOKEN', 'CS_TOKEN']);
  const adapter = new PytestLocalAdapter({ runProcess: makeRunner().run });

  const result = adapter.preflight({
    runDir,
    codeRoot,
    environmentProfilePath: PROFILE_VALID,
  });

  assert.equal(result.status, 'pass');
  assert.deepEqual(result.blocking, []);
  const secretChecks = checksNamed(result, 'secret_ref');
  assert.equal(secretChecks.length, 2);
  for (const check of secretChecks) {
    assert.equal(check.status, 'skipped');
    assert.match(check.detail, /^secret ref not set: /);
  }
});

test('preflight fails an unreadable explicit profile path', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const adapter = new PytestLocalAdapter({ runProcess: makeRunner().run });

  const result = adapter.preflight({
    runDir,
    codeRoot,
    environmentProfilePath: join(runDir, 'missing-profile.json'),
  });

  assert.equal(result.status, 'fail');
  assert.deepEqual(result.blocking, ['environment_profile_invalid']);
  assert.equal(result.env_fingerprint, null);
});

test('preflight reports a missing code root', async (t) => {
  const { runDir } = await makeDirs(t);
  const { run } = makeRunner();
  const adapter = new PytestLocalAdapter({ runProcess: run });

  const result = adapter.preflight({
    runDir,
    codeRoot: join(runDir, 'does-not-exist'),
  });

  assert.equal(result.status, 'fail');
  assert.deepEqual(result.blocking, ['code_root_missing']);
});

/* ------------------------------------------------------------------ */
/* Execute                                                             */
/* ------------------------------------------------------------------ */

test('execute blocks every plan item when preflight fails', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run, calls } = makeRunner({ pytestAvailable: false });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-A1', artifact: 'tests/test_tc_a1.py' },
    { caseId: 'TC-B2', artifact: 'tests/test_tc_b2.py' },
  ]);

  const result = adapter.execute(executeInput(runDir, codeRoot, items));

  assert.equal(result.results.length, 2);
  for (const entry of result.results) {
    assert.equal(entry.status, 'blocked');
    assert.equal(entry.failure_category, 'environment');
    assert.equal(entry.message, 'preflight_failed: pytest_not_available');
    assert.equal(entry.skip_reason, null);
    assert.deepEqual(entry.evidence, []);
    assert.equal(entry.duration_ms, 0);
  }
  assert.equal(result.metadata['mock'], false);
  assert.equal(result.metadata['preflight_failed'], true);
  assert.deepEqual(result.metadata['blocking'], ['pytest_not_available']);
  assert.equal(result.engine_version, null);
  assert.ok(
    !calls.some((call) =>
      call.args.some((arg) => arg.startsWith('--junitxml=')),
    ),
    'pytest must not run when preflight fails',
  );
});

test('execute propagates the environment fingerprint from a valid profile', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  clearEnv(t, ['ORDER_API_TOKEN', 'CS_TOKEN']);
  const { run, calls } = makeRunner({ junitFixture: 'junit-mixed.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-A1', artifact: 'tests/test_tc_a1.py' },
  ]);

  const result = adapter.execute({
    ...executeInput(runDir, codeRoot, items),
    environmentProfilePath: PROFILE_VALID,
  });

  assert.equal(result.results[0].status, 'passed');
  assert.equal(result.metadata['env_fingerprint'], PROFILE_FINGERPRINT);
  assert.equal(result.metadata['preflight_failed'], undefined);
  assert.ok(
    calls.some((call) =>
      call.args.some((arg) => arg.startsWith('--junitxml=')),
    ),
    'pytest should run when preflight passes',
  );
});

test('execute blocks and skips pytest when the profile is invalid', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run, calls } = makeRunner({ junitFixture: 'junit-mixed.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-A1', artifact: 'tests/test_tc_a1.py' },
    { caseId: 'TC-B2', artifact: 'tests/test_tc_b2.py' },
  ]);

  const result = adapter.execute({
    ...executeInput(runDir, codeRoot, items),
    environmentProfilePath: PROFILE_INVALID,
  });

  assert.equal(result.results.length, 2);
  for (const entry of result.results) {
    assert.equal(entry.status, 'blocked');
    assert.equal(entry.failure_category, 'environment');
    assert.match(entry.message ?? '', /^preflight_failed: /);
  }
  assert.equal(result.metadata['preflight_failed'], true);
  const blocking = result.metadata['blocking'] as string[];
  assert.ok(blocking.includes('environment_profile_invalid'));
  assert.ok(blocking.includes('default_env_type_invalid'));
  assert.ok(blocking.includes('executor_url_invalid'));
  assert.equal(result.metadata['env_fingerprint'], null);
  assert.ok(
    !calls.some((call) =>
      call.args.some((arg) => arg.startsWith('--junitxml=')),
    ),
    'pytest must not run when preflight fails',
  );
});

test('execute maps JUnit results to plan items and records evidence', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run } = makeRunner({ junitFixture: 'junit-mixed.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-A1', artifact: 'tests/test_tc_a1.py' },
    { caseId: 'TC-B2', artifact: 'tests/test_tc_b2.py' },
    { caseId: 'TC-C3', artifact: 'tests/test_tc_c3.py' },
    { caseId: 'TC-D4', artifact: 'tests/test_tc_d4.py' },
    { caseId: 'TC-E5', artifact: 'tests/test_tc_e5.py' },
  ]);

  const result = adapter.execute(executeInput(runDir, codeRoot, items));

  const passed = resultByCase(result, 'TC-A1');
  assert.equal(passed.status, 'passed');
  assert.equal(passed.failure_category, null);
  assert.equal(passed.duration_ms, 10);
  assert.equal(passed.code_artifact, 'tests/test_tc_a1.py');
  assert.equal(passed.evidence.length, 1);
  assert.equal(passed.evidence[0].kind, 'junit');
  assert.match(passed.evidence[0].hash ?? '', /^sha256:[a-f0-9]{64}$/);

  const failed = resultByCase(result, 'TC-B2');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failure_category, null);
  assert.equal(failed.message, 'assert 1 == 2');
  assert.equal(failed.duration_ms, 20);

  const skipped = resultByCase(result, 'TC-C3');
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.failure_category, null);
  assert.equal(skipped.skip_reason, 'not supported');
  assert.equal(skipped.message, null);

  const errored = resultByCase(result, 'TC-D4');
  assert.equal(errored.status, 'error');
  assert.equal(errored.failure_category, null);
  assert.equal(errored.message, 'fixture failed');

  const missing = resultByCase(result, 'TC-E5');
  assert.equal(missing.status, 'blocked');
  assert.equal(missing.failure_category, 'other');
  assert.equal(missing.message, 'missing_junit_result');

  assert.equal(result.provider, 'pytest-local');
  assert.equal(result.provider_version, '1.0.0');
  assert.equal(result.engine, 'pytest');
  assert.equal(result.engine_version, '8.3.4');
  assert.equal(result.metadata['exit_code'], 0);
  assert.equal(result.metadata['mock'], false);
  assert.match(String(result.metadata['command']), /-m pytest/);

  const artifactsByKind = new Map(
    result.artifacts.map((entry) => [entry.kind, entry]),
  );
  assert.deepEqual(
    [...artifactsByKind.keys()].sort(),
    ['junit', 'stderr_log', 'stdout_log'],
  );
  for (const entry of result.artifacts) {
    assert.ok(existsSync(entry.path), `missing artifact ${entry.path}`);
    assert.match(entry.hash ?? '', /^sha256:[a-f0-9]{64}$/);
  }
  assert.equal(readFileSync(String(result.metadata['stdout_path']), 'utf8'), 'collected 4 items\n');
});

test('execute scopes pytest to affected plan item selections', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run, calls } = makeRunner({ junitFixture: 'junit-mixed.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-A1', artifact: 'tests/test_tc_a1.py' },
    { caseId: 'TC-B2', artifact: 'tests/test_tc_b2.py' },
    // 同一产物的重复计划项只应作为一个选择项传入。
    { caseId: 'TC-A1-B', artifact: 'tests/test_tc_a1.py' },
  ]);

  adapter.execute(executeInput(runDir, codeRoot, items));

  const pytestCall = calls.find(
    (call) =>
      call.args[0] === '-m' &&
      call.args[1] === 'pytest' &&
      !call.args.includes('--version'),
  );
  assert.ok(pytestCall, 'pytest must run');

  const selections = pytestCall.args.filter(
    (arg) =>
      arg !== '-m' &&
      arg !== 'pytest' &&
      arg !== '-q' &&
      !arg.startsWith('--junitxml='),
  );
  assert.deepEqual(selections.sort(), [
    join(codeRoot, 'tests/test_tc_a1.py'),
    join(codeRoot, 'tests/test_tc_b2.py'),
  ].sort());
  // 绝不能把整个 code root 交给 pytest，否则未受影响用例仍会被收集执行。
  assert.equal(
    pytestCall.args.includes(codeRoot),
    false,
    'pytest must not receive the whole code root',
  );
});

test('execute refuses a code artifact that escapes the code root', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run } = makeRunner({ junitFixture: 'junit-mixed.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-A1', artifact: '../outside/test_tc_a1.py' },
  ]);

  assert.throws(
    () => adapter.execute(executeInput(runDir, codeRoot, items)),
    /路径越界/,
  );
});

test('execute refuses an empty selection instead of running the whole code root', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run, calls } = makeRunner({ junitFixture: 'junit-mixed.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });

  assert.throws(
    () => adapter.execute(executeInput(runDir, codeRoot, [])),
    /no code artifacts selected/,
  );
  assert.equal(
    calls.some(
      (call) =>
        call.args.includes('-m') &&
        call.args.includes('pytest') &&
        !call.args.includes('--version'),
    ),
    false,
    'pytest must not run without a selection',
  );
});

test('execute records unmapped JUnit tests in metadata', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run } = makeRunner({ junitFixture: 'junit-mixed.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-A1', artifact: 'tests/test_tc_a1.py' },
  ]);

  const result = adapter.execute(executeInput(runDir, codeRoot, items));

  const unmapped = result.metadata['unmapped_tests'] as Array<
    Record<string, unknown>
  >;
  assert.ok(Array.isArray(unmapped));
  assert.ok(unmapped.some((entry) => entry['name'] === 'test_extra'));
  assert.equal(result.results.length, 1);
});

test('execute reports an environment error when JUnit is missing or invalid', async (t) => {
  const cases: Array<{ label: string; options: RunnerOptions }> = [
    { label: 'missing', options: {} },
    { label: 'invalid', options: { junitContent: 'this is not xml' } },
  ];

  for (const item of cases) {
    await t.test(item.label, async (subtest) => {
      const { runDir, codeRoot } = await makeDirs(subtest);
      const { run } = makeRunner(item.options);
      const adapter = new PytestLocalAdapter({ runProcess: run });
      const items = planItems([
        { caseId: 'TC-A1', artifact: 'tests/test_tc_a1.py' },
      ]);

      const result = adapter.execute(executeInput(runDir, codeRoot, items));

      assert.equal(result.results.length, 1);
      assert.equal(result.results[0].status, 'error');
      assert.equal(result.results[0].failure_category, 'environment');
      assert.equal(result.results[0].message, 'junit_missing_or_invalid');
      assert.equal(result.metadata['exit_code'], 0);
      assert.ok(existsSync(String(result.metadata['stdout_path'])));
      assert.ok(existsSync(String(result.metadata['stderr_path'])));
    });
  }
});

test('execute falls back to the code artifact when the test name differs', async (t) => {
  const { runDir, codeRoot } = await makeDirs(t);
  const { run } = makeRunner({ junitFixture: 'junit-fallback.xml' });
  const adapter = new PytestLocalAdapter({ runProcess: run });
  const items = planItems([
    { caseId: 'TC-F', artifact: 'tests/test_tc_f.py' },
  ]);

  const result = adapter.execute(executeInput(runDir, codeRoot, items));

  assert.equal(result.results[0].status, 'passed');
  assert.equal(result.results[0].duration_ms, 40);
  assert.deepEqual(result.metadata['unmapped_tests'], []);
});

/* ------------------------------------------------------------------ */
/* JUnit parsing                                                       */
/* ------------------------------------------------------------------ */

test('parseJunitXml handles testsuites and testsuite roots', () => {
  const nested = parseJunitXml(
    '<testsuites><testsuite name="s">' +
      '<testcase classname="pkg.test_a" name="test_a" file="tests/test_a.py" time="0.25"/>' +
      '<testcase classname="pkg.test_b" name="test_b"><failure>boom</failure></testcase>' +
      '</testsuite></testsuites>',
  );
  assert.equal(nested.length, 2);
  assert.deepEqual(nested[0], {
    name: 'test_a',
    classname: 'pkg.test_a',
    file: 'tests/test_a.py',
    status: 'passed',
    duration_ms: 250,
    message: null,
  });
  assert.equal(nested[1].status, 'failed');
  assert.equal(nested[1].message, 'boom');

  const flat = parseJunitXml(
    '<testsuite><testcase name="only"/></testsuite>',
  );
  assert.equal(flat.length, 1);
  assert.deepEqual(flat[0], {
    name: 'only',
    classname: '',
    file: null,
    status: 'passed',
    duration_ms: 0,
    message: null,
  });
});

test('parseJunitXml keeps parametrized names and tolerates namespaces', () => {
  const parsed = parseJunitXml(
    '<ns:testsuites xmlns:ns="urn:junit">' +
      '<ns:testsuite>' +
      '<ns:testcase ns:name="test_x[a]" ns:classname="pkg.test_x">' +
      '<ns:skipped ns:message="later"/>' +
      '</ns:testcase>' +
      '<ns:testcase ns:name="test_y"><ns:error/></ns:testcase>' +
      '</ns:testsuite></ns:testsuites>',
  );

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'test_x[a]');
  assert.equal(parsed[0].status, 'skipped');
  assert.equal(parsed[0].message, 'later');
  assert.equal(parsed[1].status, 'error');
  assert.equal(parsed[1].message, null);
});

test('parseJunitXml rejects malformed documents', () => {
  assert.throws(() => parseJunitXml('this is not xml'));
  assert.throws(() => parseJunitXml('<testsuites><testsuite></testsuites>'));
  assert.throws(() => parseJunitXml(''));
});
