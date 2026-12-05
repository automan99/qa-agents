import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { preflightExecution } from '../execution_preflight.js';
import type { PreflightResult } from '../execution_types.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

const SCHEMAS = repoPath('schemas');
const SCHEMA_PATH = join(SCHEMAS, 'preflight-report-ir.schema.json');

function passingResult(): PreflightResult {
  return {
    provider: 'pytest-local',
    provider_version: '1.0.0',
    status: 'pass',
    checks: [
      { check: 'python_available', status: 'pass', detail: 'Python 3.14.0' },
      { check: 'pytest_available', status: 'pass', detail: 'pytest 8.3.4' },
      { check: 'code_root_exists', status: 'pass', detail: 'code root is a directory' },
      { check: 'junit_support', status: 'pass', detail: 'junit xml output is built into pytest' },
    ],
    blocking: [],
    env_fingerprint: 'sha256:' + 'a'.repeat(64),
  };
}

test('preflightExecution writes the report envelope with a deterministic hash', async (t) => {
  const dir = await tempDir(t);
  await mkdirSync(join(dir.path, 'artifacts'), { recursive: true });
  const result = passingResult();
  const adapter = { preflight: () => result };

  const first = preflightExecution({
    runDir: dir.path,
    codeRoot: dir.path,
    adapter,
  });
  const second = preflightExecution({
    runDir: dir.path,
    codeRoot: dir.path,
    adapter,
  });

  assert.equal(first.reportPath, join(dir.path, 'artifacts', 'preflight-report-ir.json'));
  assert.equal(first.report['artifact_type'], 'preflight_report_ir');
  assert.equal(first.report['schema_version'], '1.0');
  assert.equal(first.report['project_id'], 'unknown');
  assert.equal(first.report['task_id'], 'unknown');
  assert.equal(first.report['created_by'], 'atd-tool-plane');
  assert.equal(first.report['version'], 1);
  assert.equal(first.report['status'], 'pass');
  assert.equal(first.report['quality_status'], 'passed');
  assert.equal(first.report['provider'], 'pytest-local');
  assert.equal(first.report['provider_version'], '1.0.0');
  assert.deepEqual(first.report['blocking'], []);
  assert.deepEqual(first.report['checks'], result.checks);
  assert.equal(first.report['env_fingerprint'], result.env_fingerprint);
  assert.match(String(first.report['artifact_id']), /^PFR-[a-f0-9]{12}$/);
  assert.match(
    String(first.report['content_hash']),
    /^sha256:[a-f0-9]{64}$/,
  );
  assert.equal(first.result, result);

  // `created_at` is excluded from the hash, so reruns are deterministic.
  assert.equal(second.report['content_hash'], first.report['content_hash']);
  assert.equal(second.report['artifact_id'], first.report['artifact_id']);

  const onDisk = JSON.parse(readFileSync(first.reportPath, 'utf8')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(onDisk, first.report);
});

test('the preflight report validates against its schema', async (t) => {
  const dir = await tempDir(t);
  const adapter = { preflight: () => passingResult() };

  const { report } = preflightExecution({
    runDir: dir.path,
    codeRoot: dir.path,
    adapter,
  });

  assert.deepEqual(validateArtifact(report, SCHEMA_PATH, SCHEMAS), []);
});

test('preflightExecution forwards the environment profile path and keeps profile checks', async (t) => {
  const dir = await tempDir(t);
  const seen: Array<{
    runDir: string;
    codeRoot: string;
    environmentProfilePath?: string;
  }> = [];
  const profileResult: PreflightResult = {
    ...passingResult(),
    checks: [
      ...passingResult().checks,
      {
        check: 'environment_profile',
        status: 'pass',
        detail: 'environment profile valid',
      },
      {
        check: 'default_env_type',
        status: 'pass',
        detail: 'default env type: common',
      },
      {
        check: 'executor_url',
        status: 'pass',
        detail: 'executor url: http://127.0.0.1:8123',
      },
      {
        check: 'secret_ref',
        status: 'skipped',
        detail: 'secret ref not set: CS_TOKEN',
      },
    ],
    env_fingerprint: 'sha256:' + 'b'.repeat(64),
  };
  const adapter = {
    preflight: (input: {
      runDir: string;
      codeRoot: string;
      environmentProfilePath?: string;
    }) => {
      seen.push(input);
      return profileResult;
    },
  };

  const { report, result } = preflightExecution({
    runDir: dir.path,
    codeRoot: dir.path,
    environmentProfilePath: '/tmp/env-profile.json',
    adapter,
  });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].environmentProfilePath, '/tmp/env-profile.json');
  assert.equal(result, profileResult);
  assert.deepEqual(report['checks'], profileResult.checks);
  assert.equal(report['env_fingerprint'], 'sha256:' + 'b'.repeat(64));
  assert.deepEqual(validateArtifact(report, SCHEMA_PATH, SCHEMAS), []);
});

test('a failing preflight is preserved in the report', async (t) => {
  const dir = await tempDir(t);
  const failing: PreflightResult = {
    provider: 'pytest-local',
    provider_version: '1.0.0',
    status: 'fail',
    checks: [
      { check: 'python_available', status: 'pass', detail: 'Python 3.14.0' },
      {
        check: 'pytest_available',
        status: 'fail',
        detail: 'pytest unavailable (exit 1): No module named pytest',
      },
      { check: 'code_root_exists', status: 'pass', detail: 'code root is a directory' },
      { check: 'junit_support', status: 'skipped', detail: 'pytest unavailable' },
    ],
    blocking: ['pytest_not_available'],
    env_fingerprint: null,
  };
  const adapter = { preflight: () => failing };

  const { report, result } = preflightExecution({
    runDir: dir.path,
    codeRoot: dir.path,
    adapter,
  });

  assert.equal(result, failing);
  assert.equal(report['status'], 'fail');
  assert.equal(report['quality_status'], 'failed');
  assert.deepEqual(report['blocking'], ['pytest_not_available']);
  assert.deepEqual(report['checks'], failing.checks);
  assert.equal(report['env_fingerprint'], null);
  assert.deepEqual(validateArtifact(report, SCHEMA_PATH, SCHEMAS), []);
});
