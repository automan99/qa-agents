import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { ValueError } from '../common.js';
import {
  importEnvironmentProfile,
  type ImportEnvironmentProfileOptions,
  validateEnvironmentProfile,
} from '../environment_profile.js';
import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'environment',
);
const SCHEMAS = repoPath('schemas');
const SCHEMA_PATH = join(SCHEMAS, 'environment-profile-ir.schema.json');

interface TestContext {
  after: (fn: () => void | Promise<void>) => void;
}

function fixture(name: string): string {
  return join(FIXTURES, name);
}

async function tempRunDir(t: TestContext, label: string): Promise<string> {
  const runDir = await mkdtemp(join(tmpdir(), `atd-env-${label}-`));
  t.after(async () => {
    await rm(runDir, { recursive: true, force: true });
  });
  return runDir;
}

function importFailure(options: ImportEnvironmentProfileOptions): ValueError {
  try {
    importEnvironmentProfile(options);
  } catch (error) {
    if (error instanceof ValueError) return error;
    throw error;
  }
  throw new Error('expected ValueError');
}

function stripCreatedAt(
  profile: Record<string, unknown>,
): Record<string, unknown> {
  const { created_at: _createdAt, ...rest } = profile;
  return rest;
}

test('valid YAML profile imports, writes an artifact, and validates', async (t) => {
  const runDir = await tempRunDir(t, 'valid');
  const result = importEnvironmentProfile({
    runDir,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
    file: fixture('valid.yaml'),
  });

  assert.ok(existsSync(result.profilePath));
  const onDisk = JSON.parse(
    await readFile(result.profilePath, 'utf8'),
  ) as Record<string, unknown>;
  assert.deepEqual(onDisk, result.profile);

  assert.equal(result.profile['artifact_type'], 'environment_profile_ir');
  assert.equal(result.profile['project_id'], 'PROJ-1');
  assert.equal(result.profile['task_id'], 'TASK-1');
  assert.equal(result.profile['created_by'], 'environment-profile');
  assert.equal(result.profile['status'], 'draft');
  assert.equal(result.profile['quality_status'], 'pending');
  assert.match(
    String(result.profile['env_fingerprint']),
    /^sha256:[a-f0-9]{64}$/,
  );

  const testbeds = result.profile['testbeds'] as Array<Record<string, unknown>>;
  const orderBed = testbeds.find((bed) => bed['name'] === 'tb-order-01');
  assert.ok(orderBed);
  assert.deepEqual(orderBed['secret_refs'], ['ORDER_API_TOKEN']);

  const executors = result.profile['executors'] as Array<
    Record<string, unknown>
  >;
  assert.equal(executors[0]?.['token_ref'], 'CS_TOKEN');

  assert.deepEqual(
    validateArtifact(result.profile, SCHEMA_PATH, SCHEMAS),
    [],
  );
});

test('JSON profiles are detected and default redaction is secrets', async (t) => {
  const runDir = await tempRunDir(t, 'json');
  const result = importEnvironmentProfile({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('valid.json'),
  });

  assert.equal(result.profile['task_id'], 'PROJ-1');
  assert.deepEqual(result.profile['redaction'], { mode: 'secrets' });
  assert.deepEqual(
    validateArtifact(result.profile, SCHEMA_PATH, SCHEMAS),
    [],
  );
});

test('missing env_types, default mismatch, and unknown testbed env type are errors', async (t) => {
  const runDir = await tempRunDir(t, 'shape');

  const missing = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('missing-env-types.yaml'),
  });
  assert.match(missing.message, /env_types/);

  const defaultMismatch = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('default-not-in-types.yaml'),
  });
  assert.match(defaultMismatch.message, /default_env_type/);

  const unknownType = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('unknown-testbed-env-type.yaml'),
  });
  assert.match(unknownType.message, /testbeds\[0\]\.env_type/);
  assert.match(unknownType.message, /staging/);
});

test('plaintext secret keys in variables are rejected without echoing values', async (t) => {
  const runDir = await tempRunDir(t, 'secret-key');
  const error = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('secret-key.yaml'),
  });

  assert.match(error.message, /testbeds\[0\]\.variables\.api_token/);
  assert.match(error.message, /testbeds\[0\]\.variables\.password/);
  assert.ok(!error.message.includes('abc123'));
  assert.ok(!error.message.includes('hunter2'));
});

test('variable values matching secret patterns are rejected', async (t) => {
  const runDir = await tempRunDir(t, 'secret-value');

  const github = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('secret-value.yaml'),
  });
  assert.match(github.message, /testbeds\[0\]\.variables\.endpoint/);
  assert.match(github.message, /github_token/);
  assert.ok(!github.message.includes('ghp_'));

  const apiKey = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('secret-value-sk.yaml'),
  });
  assert.match(apiKey.message, /testbeds\[0\]\.variables\.endpoint/);
  assert.match(apiKey.message, /api_key_prefix/);
  assert.ok(!apiKey.message.includes('sk-'));
});

test('secret_refs and token_ref accept reference names', async (t) => {
  const runDir = await tempRunDir(t, 'refs');
  const result = importEnvironmentProfile({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('valid.yaml'),
  });

  const testbeds = result.profile['testbeds'] as Array<Record<string, unknown>>;
  assert.ok(
    testbeds.every((bed) =>
      (bed['secret_refs'] as string[]).every(
        (ref) => ref.length > 0 && !/[=:]/.test(ref),
      ),
    ),
  );
  const executors = result.profile['executors'] as Array<
    Record<string, unknown>
  >;
  assert.equal(executors[0]?.['token_ref'], 'CS_TOKEN');

  const assignment = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('bad-secret-ref.yaml'),
  });
  assert.match(assignment.message, /secret_refs\[0\]/);
  assert.match(assignment.message, /赋值符/);
});

test('unknown capability and relative URLs are errors', async (t) => {
  const runDir = await tempRunDir(t, 'bad-shape');

  const capability = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('bad-capability.yaml'),
  });
  assert.match(capability.message, /testbeds\[0\]\.capabilities\[1\]/);
  assert.match(capability.message, /quantum/);

  const relative = importFailure({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('relative-url.yaml'),
  });
  assert.match(relative.message, /executors\[0\]\.http_base_url/);
  assert.match(relative.message, /mcp_endpoints\[0\]/);
});

test('apply false computes the profile without writing anything', async (t) => {
  const runDir = await tempRunDir(t, 'apply-false');
  const result = importEnvironmentProfile({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('valid.yaml'),
    apply: false,
  });

  assert.equal(existsSync(result.profilePath), false);
  assert.equal(existsSync(join(runDir, 'artifacts')), false);
  assert.equal(result.profile['artifact_type'], 'environment_profile_ir');
});

test('re-importing the same profile is deterministic', async (t) => {
  const runDir = await tempRunDir(t, 'deterministic');
  const options: ImportEnvironmentProfileOptions = {
    runDir,
    projectId: 'PROJ-1',
    file: fixture('valid.yaml'),
  };

  const first = importEnvironmentProfile(options);
  const second = importEnvironmentProfile(options);

  assert.equal(
    first.profile['env_fingerprint'],
    second.profile['env_fingerprint'],
  );
  assert.equal(first.profile['content_hash'], second.profile['content_hash']);
  assert.deepEqual(
    stripCreatedAt(first.profile),
    stripCreatedAt(second.profile),
  );
});

test('written environment profile validates against the IR schema', async (t) => {
  const runDir = await tempRunDir(t, 'schema');
  const result = importEnvironmentProfile({
    runDir,
    projectId: 'PROJ-1',
    file: fixture('valid.json'),
  });

  const onDisk = JSON.parse(
    await readFile(result.profilePath, 'utf8'),
  ) as Record<string, unknown>;
  assert.deepEqual(validateArtifact(onDisk, SCHEMA_PATH, SCHEMAS), []);
});

test('validateEnvironmentProfile reports multiple errors at once', () => {
  const errors = validateEnvironmentProfile({
    env_types: ['order-test', 'order-test'],
    default_env_type: 'staging',
    testbeds: [{ name: '', env_type: 'staging', capabilities: ['quantum'] }],
    executors: [{ name: 'cs-01', http_base_url: 'localhost:8123' }],
    mcp_endpoints: ['not-a-url'],
    redaction: { mode: 'everything' },
  });

  assert.ok(errors.some((error) => error.includes('重复的环境类型')));
  assert.ok(errors.some((error) => error.includes('default_env_type')));
  assert.ok(errors.some((error) => error.includes('testbeds[0].env_type')));
  assert.ok(errors.some((error) => error.includes('testbeds[0].capabilities[0]')));
  assert.ok(errors.some((error) => error.includes('executors[0].http_base_url')));
  assert.ok(errors.some((error) => error.includes('mcp_endpoints[0]')));
  assert.ok(errors.some((error) => error.includes('redaction.mode')));
});
