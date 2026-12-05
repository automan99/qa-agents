import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath, runCli, tempDir } from './helpers.js';

const EXEC_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'execution',
);

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

/** 最小运行：计划与代码清单来自 P3 执行 fixture，外加一份 run.json。 */
async function makeRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<string> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  const artifacts = join(runDir, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(EXEC_FIXTURES, 'automation-plan-ir.json'),
    join(artifacts, 'automation-plan-ir.json'),
  );
  await copyFile(
    join(EXEC_FIXTURES, 'code-manifest.json'),
    join(artifacts, 'code-manifest.json'),
  );
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify(
      {
        run_id: 'RUN-EXEC',
        project_id: 'P-EXEC',
        task_id: 'T-EXEC',
        phases: {},
        gates: {},
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  return runDir;
}

test('mock execution chain: preflight → execute → E-G3', async (t) => {
  const runDir = await makeRun(t);

  const preflight = await runCli([
    'preflight-execution',
    '--run-dir',
    runDir,
    '--provider',
    'mock-pytest',
    '--json',
  ]);
  assert.equal(preflight.status, 0, preflight.stdout + preflight.stderr);
  assert.ok(
    existsSync(join(runDir, 'artifacts', 'preflight-report-ir.json')),
  );

  const execute = await runCli([
    'execute-automation',
    '--run-dir',
    runDir,
    '--provider',
    'mock-pytest',
    '--json',
  ]);
  assert.equal(execute.status, 0, execute.stdout + execute.stderr);
  assert.ok(
    existsSync(join(runDir, 'artifacts', 'execution-report-ir.json')),
  );

  const allowed = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G3',
    '--run-dir',
    runDir,
    '--allow-mock',
    '--json',
  ]);
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);

  // 不带 --allow-mock：mock 证据必须阻断。
  const blocked = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G3',
    '--run-dir',
    runDir,
    '--json',
  ]);
  assert.equal(blocked.status, 1);
  const blockedResult = JSON.parse(blocked.stdout) as { blockers: string[] };
  assert.ok(
    blockedResult.blockers.includes('mock_evidence_requires_conformance'),
  );
});

test('pytest-local preflight fails closed without pytest', async (t) => {
  const runDir = await makeRun(t);

  const result = await runCli([
    'preflight-execution',
    '--run-dir',
    runDir,
    '--provider',
    'pytest-local',
    '--json',
  ]);
  assert.equal(result.status, 1);
  const parsed = JSON.parse(result.stdout) as {
    status: string;
    blocking: string[];
  };
  assert.equal(parsed.status, 'fail');
  assert.ok(parsed.blocking.includes('pytest_not_available'));
  assert.ok(
    existsSync(join(runDir, 'artifacts', 'preflight-report-ir.json')),
  );
});

test('execute-automation with pytest-local writes no execution report when preflight fails', async (t) => {
  const runDir = await makeRun(t);

  const result = await runCli([
    'execute-automation',
    '--run-dir',
    runDir,
    '--provider',
    'pytest-local',
    '--json',
  ]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  // fail closed：预检失败时不得写执行报告，也不得声称已执行。
  assert.ok(
    !existsSync(join(runDir, 'artifacts', 'execution-report-ir.json')),
  );
});

test('record-execution ingests a raw result file', async (t) => {
  const runDir = await makeRun(t);
  const rawPath = join(runDir, 'raw-execution.json');
  await writeFile(
    rawPath,
    JSON.stringify(
      {
        provider: 'pytest-local',
        provider_version: '1.0.0',
        engine: 'pytest',
        engine_version: '8.3.4',
        started_at: '2026-12-05T10:00:00Z',
        finished_at: '2026-12-05T10:00:01Z',
        results: [
          {
            case_id: 'TC-EXEC-001',
            code_artifact: 'tests/exec/test_tc_exec_001.py',
            status: 'passed',
            duration_ms: 5,
            failure_category: null,
            skip_reason: null,
            message: null,
            evidence: [],
            retry_of: null,
          },
          {
            case_id: 'TC-EXEC-002',
            code_artifact: 'tests/exec/test_tc_exec_002.py',
            status: 'passed',
            duration_ms: 5,
            failure_category: null,
            skip_reason: null,
            message: null,
            evidence: [],
            retry_of: null,
          },
        ],
        artifacts: [],
        metadata: {},
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const result = await runCli([
    'record-execution',
    '--run-dir',
    runDir,
    '--raw',
    rawPath,
    '--json',
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const parsed = JSON.parse(result.stdout) as { report_path: string };
  assert.ok(existsSync(parsed.report_path));
  const report = await readJson<Record<string, any>>(parsed.report_path);
  assert.equal(report['artifact_type'], 'execution_report_ir');
  const results = report['runs'][0]['results'] as unknown[];
  assert.equal(results.length, 2);
});

test('check-automation-gate E-G3 writes gates/E-G3.json and run.json.gates', async (t) => {
  const runDir = await makeRun(t);

  const executed = await runCli([
    'execute-automation',
    '--run-dir',
    runDir,
    '--provider',
    'mock-pytest',
    '--json',
  ]);
  assert.equal(executed.status, 0, executed.stdout + executed.stderr);

  const result = await runCli([
    'check-automation-gate',
    '--gate',
    'E-G3',
    '--run-dir',
    runDir,
    '--allow-mock',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const gatePath = join(runDir, 'gates', 'E-G3.json');
  assert.ok(existsSync(gatePath));
  const gate = await readJson<Record<string, any>>(gatePath);
  assert.equal(gate['gate'], 'E-G3');
  assert.equal(gate['status'], 'pass');

  const run = await readJson<Record<string, any>>(join(runDir, 'run.json'));
  assert.equal((run['gates'] as Record<string, any>)['E-G3'], 'pass');
});
