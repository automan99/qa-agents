import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { bashPaths, evaluateToolInput, shlexSplit, ShlexError } from '../hook_guard.js';
import { loadPatterns, redactText } from '../redaction.js';
import { checkPath } from '../security.js';
import { repoPath, repoRoot, runCli, tempDir } from './helpers.js';

/** 在指定环境变量下运行一段同步/异步逻辑，结束后恢复原值。 */
async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => void | Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Allowlist                                                           */
/* ------------------------------------------------------------------ */

test('test_path_inside_allowed_root_passes', async (t) => {
  const tmp = await tempDir(t);
  await withEnv({ ATD_ALLOWED_ROOTS: tmp.path }, () => {
    assert.deepEqual(checkPath(join(tmp.path, 'run'), 'run_dir'), []);
  });
});

test('test_path_outside_allowed_root_is_rejected', async (t) => {
  const allowed = await tempDir(t);
  const other = await tempDir(t);
  await withEnv({ ATD_ALLOWED_ROOTS: allowed.path }, () => {
    const errors = checkPath(join(other.path, 'run'), 'run_dir');
    assert.ok(errors.length > 0);
    assert.ok(errors[0].includes('不在允许的根目录内'));
  });
});

test('test_relative_traversal_is_rejected', async (t) => {
  const allowed = await tempDir(t);
  await withEnv({ ATD_ALLOWED_ROOTS: allowed.path }, () => {
    const errors = checkPath(join(allowed.path, '..', 'escape'), 'run_dir');
    assert.ok(errors.length > 0);
  });
});

test('test_security_check_cli', async (t) => {
  const allowed = await tempDir(t);
  const other = await tempDir(t);
  const env = { ...process.env, ATD_ALLOWED_ROOTS: allowed.path };
  const inside = await runCli(
    ['security-check', '--path', join(allowed.path, 'x')],
    { env },
  );
  const outside = await runCli(
    ['security-check', '--path', join(other.path, 'x')],
    { env },
  );
  assert.equal(inside.status, 0, inside.stderr);
  assert.equal((JSON.parse(inside.stdout) as { allowed: boolean }).allowed, true);
  assert.notEqual(outside.status, 0);
  assert.equal(
    (JSON.parse(outside.stdout) as { allowed: boolean }).allowed,
    false,
  );
});

test('test_cli_rejects_run_dir_outside_allowlist', async (t) => {
  const allowed = await tempDir(t);
  const other = await tempDir(t);
  const run = join(other.path, 'run');
  await mkdir(join(run, 'artifacts'), { recursive: true });
  await writeFile(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1' }),
    'utf8',
  );
  const result = await runCli(['plan', '--run-dir', run], {
    env: { ...process.env, ATD_ALLOWED_ROOTS: allowed.path },
  });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('不在允许的根目录内'));
});

test('test_strict_mode_without_allowlist_denies_cli', async (t) => {
  const tmp = await tempDir(t);
  const run = join(tmp.path, 'run');
  await mkdir(join(run, 'artifacts'), { recursive: true });
  await writeFile(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1' }),
    'utf8',
  );
  const result = await runCli(['plan', '--run-dir', run], {
    env: {
      ...process.env,
      ATD_SECURITY_STRICT: '1',
      ATD_ALLOWED_ROOTS: undefined,
    },
  });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('ATD_ALLOWED_ROOTS'));
});

/* ------------------------------------------------------------------ */
/* Redaction                                                           */
/* ------------------------------------------------------------------ */

test('test_secret_is_redacted_and_counted', () => {
  const text = 'aws_key=AKIA1234567890ABCDEF\npassword: hunter2';
  const [redacted, findings] = redactText(text, 'secrets');
  assert.ok(!redacted.includes('AKIA1234567890ABCDEF'));
  assert.ok(!redacted.includes('hunter2'));
  assert.ok(redacted.includes('[REDACTED:'));
  assert.ok(findings.length > 0);
});

test('test_none_mode_is_noop', () => {
  const text = 'password: hunter2';
  const [redacted, findings] = redactText(text, 'none');
  assert.equal(redacted, text);
  assert.deepEqual(findings, []);
});

test('test_pii_requires_pii_mode', () => {
  const text = 'contact alice@example.com';
  const [secretsOnly] = redactText(text, 'secrets');
  assert.ok(secretsOnly.includes('alice@example.com'));
  const [pii, findings] = redactText(text, 'pii');
  assert.ok(!pii.includes('alice@example.com'));
  assert.ok(findings.some((item) => item.pattern === 'email'));
});

test('test_redact_cli_writes_output', async (t) => {
  const tmp = await tempDir(t);
  const source = join(tmp.path, 'doc.md');
  const output = join(tmp.path, 'redacted.md');
  await writeFile(source, 'token: abcdefghijklmnop', 'utf8');
  const result = await runCli(['redact', '--doc', source, '--out', output]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(await readFile(output, 'utf8')).includes('abcdefghijklmnop'));
});

test('test_parse_docs_redacts_sensitive_values_by_default', async (t) => {
  const tmp = await tempDir(t);
  const run = join(tmp.path, 'run');
  await mkdir(join(run, 'artifacts'), { recursive: true });
  await writeFile(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1' }),
    'utf8',
  );
  const doc = join(tmp.path, 'prd.md');
  await writeFile(doc, '# Config\npassword: hunter2\n', 'utf8');
  const result = await runCli([
    'parse-docs',
    '--run-dir',
    run,
    '--doc',
    doc,
    '--document-id',
    'DOC-1',
    '--version',
    'v1',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(
    await readFile(join(run, 'artifacts', 'document-ir.json'), 'utf8'),
  ) as {
    sections: Array<{ content: string }>;
    redactions: unknown;
  };
  const content = data.sections.map((section) => section.content).join('\n');
  assert.ok(!content.includes('hunter2'));
  assert.ok(data.redactions);
});

test('test_custom_patterns_redact', async (t) => {
  const tmp = await tempDir(t);
  const patternsPath = join(tmp.path, 'patterns.yaml');
  await writeFile(
    patternsPath,
    "patterns:\n  - name: employee_id\n    pattern: 'EMP-[0-9]{6}'\n",
    'utf8',
  );
  const patterns = loadPatterns(patternsPath);
  const [redacted, findings] = redactText(
    'employee EMP-123456',
    'secrets',
    patterns,
  );
  assert.ok(!redacted.includes('EMP-123456'));
  assert.ok(findings.some((item) => item.pattern === 'employee_id'));
});

test('test_invalid_pattern_file_is_rejected', async (t) => {
  const tmp = await tempDir(t);
  const patternsPath = join(tmp.path, 'patterns.yaml');
  await writeFile(
    patternsPath,
    "patterns:\n  - name: broken\n    pattern: '('\n",
    'utf8',
  );
  assert.throws(
    () => loadPatterns(patternsPath),
    (error: unknown) => (error as Error).name === 'ValueError',
  );
});

test('test_parse_docs_custom_pattern_cli', async (t) => {
  const tmp = await tempDir(t);
  const run = join(tmp.path, 'run');
  await mkdir(join(run, 'artifacts'), { recursive: true });
  await writeFile(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1' }),
    'utf8',
  );
  const doc = join(tmp.path, 'prd.md');
  await writeFile(doc, '# Staff\nemployee EMP-123456\n', 'utf8');
  const patterns = join(tmp.path, 'patterns.yaml');
  await writeFile(
    patterns,
    "patterns:\n  - name: employee_id\n    pattern: 'EMP-[0-9]{6}'\n",
    'utf8',
  );
  const result = await runCli([
    'parse-docs',
    '--run-dir',
    run,
    '--doc',
    doc,
    '--document-id',
    'DOC-1',
    '--version',
    'v1',
    '--redaction-patterns',
    patterns,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = await readFile(
    join(run, 'artifacts', 'document-ir.json'),
    'utf8',
  );
  assert.ok(!data.includes('EMP-123456'));
});

test('test_parse_docs_blocks_on_redactions', async (t) => {
  const tmp = await tempDir(t);
  const run = join(tmp.path, 'run');
  await mkdir(join(run, 'artifacts'), { recursive: true });
  await writeFile(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1' }),
    'utf8',
  );
  const doc = join(tmp.path, 'prd.md');
  await writeFile(doc, '# Config\npassword: hunter2\n', 'utf8');
  const result = await runCli([
    'parse-docs',
    '--run-dir',
    run,
    '--doc',
    doc,
    '--document-id',
    'DOC-1',
    '--version',
    'v1',
    '--block-on-redactions',
  ]);
  assert.notEqual(result.status, 0);
  assert.ok((result.stdout + result.stderr).toLowerCase().includes('redact'));
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(join(run, 'artifacts', 'document-ir.json')), false);
});

test('test_redact_cli_blocks_on_findings', async (t) => {
  const tmp = await tempDir(t);
  const source = join(tmp.path, 'doc.md');
  const output = join(tmp.path, 'redacted.md');
  await writeFile(source, 'password: hunter2', 'utf8');
  const result = await runCli([
    'redact',
    '--doc',
    source,
    '--out',
    output,
    '--block-on-redactions',
  ]);
  assert.notEqual(result.status, 0);
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(output), false);
});

/* ------------------------------------------------------------------ */
/* Hook guard                                                          */
/* ------------------------------------------------------------------ */

test('test_bash_run_dir_outside_allowlist_is_denied', async (t) => {
  const allowed = await tempDir(t);
  const other = await tempDir(t);
  await withEnv({ ATD_ALLOWED_ROOTS: allowed.path }, () => {
    const result = evaluateToolInput('Bash', {
      command: `node tools/atd/cli.ts plan --run-dir ${join(other.path, 'run')}`,
    });
    assert.equal(result.decision, 'deny');
    assert.ok(result.reason);
  });
});

test('test_bash_run_dir_inside_allowlist_is_allowed', async (t) => {
  const allowed = await tempDir(t);
  await withEnv({ ATD_ALLOWED_ROOTS: allowed.path }, () => {
    const result = evaluateToolInput('Bash', {
      command: `node tools/atd/cli.ts plan --run-dir ${join(allowed.path, 'run')}`,
    });
    assert.equal(result.decision, 'allow');
  });
});

test('test_ordinary_project_read_is_allowed', async (t) => {
  const allowed = await tempDir(t);
  await withEnv({ ATD_ALLOWED_ROOTS: allowed.path }, () => {
    const result = evaluateToolInput('Read', {
      file_path: repoPath('README.md'),
    });
    assert.equal(result.decision, 'allow');
  });
});

test('test_strict_mode_without_allowlist_denies_hook_paths', async () => {
  await withEnv(
    { ATD_SECURITY_STRICT: '1', ATD_ALLOWED_ROOTS: undefined },
    () => {
      const result = evaluateToolInput('Bash', {
        command: 'atd plan --run-dir /tmp/elsewhere/run',
      });
      assert.equal(result.decision, 'deny');
      assert.ok(result.reason.includes('ATD_ALLOWED_ROOTS'));
    },
  );
});

test('test_native_question_in_atd_workspace_is_denied', async (t) => {
  const workspace = await tempDir(t);
  await mkdir(join(workspace.path, '.atd', 'projects'), { recursive: true });
  await withEnv({ ATD_ALLOW_NATIVE_QUESTIONS: undefined }, () => {
    const result = evaluateToolInput(
      'AskUserQuestion',
      { questions: [] },
      { cwd: workspace.path },
    );
    assert.equal(result.decision, 'deny');
    assert.ok(result.reason.includes('ask-decision'));
  });
});

test('test_native_question_outside_atd_workspace_is_allowed', async (t) => {
  const workspace = await tempDir(t);
  await withEnv({ ATD_ALLOW_NATIVE_QUESTIONS: undefined }, () => {
    const result = evaluateToolInput(
      'AskUserQuestion',
      { questions: [] },
      { cwd: workspace.path },
    );
    assert.equal(result.decision, 'allow');
  });
});

test('test_native_question_can_be_allowed_by_env', async (t) => {
  const workspace = await tempDir(t);
  await mkdir(join(workspace.path, '.atd', 'projects'), { recursive: true });
  await withEnv({ ATD_ALLOW_NATIVE_QUESTIONS: '1' }, () => {
    const result = evaluateToolInput(
      'AskUserQuestion',
      { questions: [] },
      { cwd: workspace.path },
    );
    assert.equal(result.decision, 'allow');
  });
});

function runHookGuard(
  input: string,
  env: NodeJS.ProcessEnv,
): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        repoPath('tools', 'atd', 'hook_guard.ts'),
        '--host',
        'claude-code',
      ],
      {
        cwd: repoRoot(),
        env: { ...process.env, ...env },
        input,
        encoding: 'utf8',
      },
    );
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const failure = error as {
      status?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      status: typeof failure.status === 'number' ? failure.status : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
    };
  }
}

test('test_hook_cli_emits_claude_deny_json', async (t) => {
  const allowed = await tempDir(t);
  const other = await tempDir(t);
  const payload = JSON.stringify({
    tool_name: 'Bash',
    tool_input: {
      command: `atd plan --run-dir ${join(other.path, 'run')}`,
    },
  });
  const result = runHookGuard(payload, {
    ...process.env,
    ATD_ALLOWED_ROOTS: allowed.path,
  } as NodeJS.ProcessEnv);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout) as {
    hookSpecificOutput: { permissionDecision: string };
  };
  assert.equal(data.hookSpecificOutput.permissionDecision, 'deny');
});

test('test_hook_cli_denies_native_questions_in_atd_workspace', async (t) => {
  const workspace = await tempDir(t);
  await mkdir(join(workspace.path, '.atd', 'projects'), { recursive: true });
  const payload = JSON.stringify({
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [] },
    cwd: workspace.path,
  });
  const env = { ...process.env };
  delete env['ATD_ALLOW_NATIVE_QUESTIONS'];
  const result = runHookGuard(payload, env);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
  };
  assert.equal(data.hookSpecificOutput.permissionDecision, 'deny');
  assert.ok(data.hookSpecificOutput.permissionDecisionReason.includes('ask-decision'));
});

/* ------------------------------------------------------------------ */
/* 最小 shlex 分词器直接测试                                             */
/* ------------------------------------------------------------------ */

test('shlex_splits_plain_and_quoted_tokens', () => {
  assert.deepEqual(shlexSplit('a  b\tc'), ['a', 'b', 'c']);
  assert.deepEqual(shlexSplit('cmd --run-dir "/tmp/a b/run"'), [
    'cmd',
    '--run-dir',
    '/tmp/a b/run',
  ]);
  assert.deepEqual(shlexSplit("cmd --out '/tmp/c d/x'"), [
    'cmd',
    '--out',
    '/tmp/c d/x',
  ]);
});

test('shlex_handles_backslash_escapes', () => {
  assert.deepEqual(shlexSplit('a\\ b'), ['a b']);
  assert.deepEqual(shlexSplit('"a\\"b"'), ['a"b']);
  assert.deepEqual(shlexSplit('"a\\\\b"'), ['a\\b']);
  // 双引号内其余反斜杠按字面保留。
  assert.deepEqual(shlexSplit('"a\\nb"'), ['a\\nb']);
  // 空引号产生空 token。
  assert.deepEqual(shlexSplit('a "" b'), ['a', '', 'b']);
});

test('shlex_unterminated_quote_errors', () => {
  assert.throws(() => shlexSplit('"unterminated'), ShlexError);
  assert.throws(() => shlexSplit("'unterminated"), ShlexError);
});

test('bash_paths_supports_equals_and_separate_forms', () => {
  assert.deepEqual(bashPaths('atd plan --run-dir=/tmp/r --out /tmp/o'), [
    '/tmp/r',
    '/tmp/o',
  ]);
  // 未闭合引号时退回空白切分（与 Python 一致，保留引号字符）。
  assert.deepEqual(bashPaths('atd plan --run-dir "/tmp/r'), ['"/tmp/r']);
  // 普通参数不计入。
  assert.deepEqual(bashPaths('atd plan --scope global'), []);
});
