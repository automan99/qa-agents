import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import {
  baselineContentHash,
  sealAutomationBaseline,
  verifyAutomationBaseline,
} from '../automation_baseline.js';
import { publishAutomationCode } from '../automation_publish.js';
import { pyJsonDumps, sha256File, sha256Text } from '../common.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

type Dict = Record<string, unknown>;

const PUBLISH_FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'publish',
);
const SCHEMAS_DIR = repoPath('schemas');
const OTHER_HASH = 'sha256:' + 'a'.repeat(64);
const STAGE_GATES = ['E-G1', 'E-G2', 'E-G3', 'E-G4'];
const CODE_FILE = 'tests/order/test_tc_1.py';
const KEYWORD_FILE = 'keywords/order/login.py';

interface RunHandle {
  root: string;
  runDir: string;
  targetRoot: string;
  baselineDir: string;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function readJson(path: string): Promise<Dict> {
  return JSON.parse(await readFile(path, 'utf8')) as Dict;
}

function envelope(artifactType: string, contentHash = OTHER_HASH): Dict {
  return {
    artifact_id: `${artifactType.toUpperCase()}-1`,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P-BASELINE',
    task_id: 'T-BASELINE',
    source_refs: [
      { artifact_type: 'test_case_ir', path: 'artifacts/test-case-ir.json' },
    ],
    created_by: 'test',
    created_at: '2026-12-05T10:00:00Z',
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
  };
}

/**
 * 搭一个可发布、可封存的 run：代码清单的 content_hash 与 scaffold 写入口径
 * 一致，发布记录由 `publishAutomationCode` 真实生成。
 */
async function makeRun(t: TestContext): Promise<RunHandle> {
  const temp = await tempDir(t);
  const root = temp.path;
  const runDir = join(root, 'run');
  const codeRoot = join(runDir, 'workspace', 'code');
  const targetRoot = join(root, 'target');
  const artifactsDir = join(runDir, 'artifacts');
  await mkdir(targetRoot, { recursive: true });

  const destination = join(codeRoot, CODE_FILE);
  await mkdir(dirname(destination), { recursive: true });
  await cp(join(PUBLISH_FIXTURES, 'code', CODE_FILE), destination);
  const codeHash = sha256File(destination);

  const artifacts: Dict[] = [
    {
      path: CODE_FILE,
      language: 'python',
      framework: 'pytest',
      content_hash: codeHash,
      generated_by: { agent_id: 'test', run_id: null },
      source_case_ids: ['TC-1'],
      keyword_ids: ['KW-LOGIN'],
      dependencies: [],
      status: 'generated',
    },
  ];
  const core: Dict = { code_root: 'workspace/code', artifacts };
  const manifestHash = sha256Text(pyJsonDumps(core, { sortKeys: true }));

  const keywordPath = join(runDir, 'workspace', KEYWORD_FILE);
  await mkdir(dirname(keywordPath), { recursive: true });
  await writeFile(keywordPath, 'def kw_login():\n    return True\n', 'utf8');

  await writeJson(join(artifactsDir, 'keyword-ir.json'), {
    ...envelope('keyword_ir'),
    keywords: [
      {
        keyword_id: 'KW-LOGIN',
        path: KEYWORD_FILE,
        status: 'implemented',
        origin: 'generated',
        implementation_hash: sha256File(keywordPath),
        case_ids: [],
        source_refs: [{}],
      },
    ],
  });
  await writeJson(join(artifactsDir, 'automation-plan-ir.json'), {
    ...envelope('automation_plan_ir'),
    code_root: 'workspace/code',
    target_root: targetRoot,
    items: [
      {
        case_id: 'TC-1',
        code_artifact: CODE_FILE,
        target_path: CODE_FILE,
        language: 'python',
        framework: 'pytest',
        env_type: 'default',
        testbed: null,
        scenes: ['common'],
        keyword_ids: ['KW-LOGIN'],
        shard_id: 'shard-001',
        automation_disposition: 'auto',
        depends_on: [],
      },
    ],
    shards: [],
  });
  await writeJson(join(artifactsDir, 'code-manifest.json'), {
    ...envelope('code_manifest', manifestHash),
    ...core,
  });
  await writeJson(join(artifactsDir, 'execution-report-ir.json'), {
    ...envelope('execution_report_ir'),
    runs: [],
  });
  await writeJson(join(artifactsDir, 'automation-review-report.json'), {
    ...envelope('automation_review_report'),
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: OTHER_HASH,
    findings: [],
    target_artifacts: [CODE_FILE, KEYWORD_FILE],
  });
  for (const gate of STAGE_GATES) {
    await writeJson(join(runDir, 'gates', `${gate}.json`), {
      gate,
      status: 'pass',
      blockers: [],
      warnings: [],
      checked_at: '2026-12-05T10:00:00Z',
    });
  }

  return { root, runDir, targetRoot, baselineDir: join(root, 'baseline') };
}

async function publishedRun(t: TestContext): Promise<RunHandle> {
  const run = await makeRun(t);
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  return run;
}

/* ------------------------------------------------------------------ */
/* 封存                                                                */
/* ------------------------------------------------------------------ */

test('seal writes descriptor and sealed artifact with matching hashes', async (t) => {
  const run = await publishedRun(t);
  const record = await readJson(
    join(run.runDir, 'artifacts', 'publish-record-ir.json'),
  );
  const manifest = await readJson(
    join(run.runDir, 'artifacts', 'code-manifest.json'),
  );

  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });

  assert.equal(existsSync(sealed.descriptorPath), true);
  assert.equal(existsSync(sealed.artifactPath), true);
  assert.equal(sealed.descriptorPath, join(run.baselineDir, 'automation-baseline.json'));

  const descriptor = await readJson(sealed.descriptorPath);
  assert.equal(descriptor['artifact_type'], 'automation_baseline');
  assert.equal(descriptor['baseline_dir'], run.baselineDir);
  assert.equal(descriptor['code_manifest_hash'], manifest['content_hash']);
  assert.equal(descriptor['publish_record_hash'], record['content_hash']);
  assert.equal(descriptor['sealed'], true);
  assert.equal(descriptor['content_hash'], baselineContentHash(descriptor));

  const files = descriptor['files'] as Dict[];
  assert.deepEqual(
    files.map((file) => [file['path'], file['kind']]),
    [
      [KEYWORD_FILE, 'keyword'],
      [CODE_FILE, 'test_code'],
    ],
  );
  for (const file of files) {
    assert.equal(typeof file['target_hash'], 'string');
  }

  const artifact = await readJson(sealed.artifactPath);
  assert.equal(artifact['artifact_type'], 'automation_baseline_ir');
  assert.equal(artifact['sealed'], true);
  assert.equal(artifact['publish_record_hash'], record['content_hash']);
  assert.equal(artifact['code_manifest_hash'], manifest['content_hash']);
  assert.equal(artifact['content_hash'], baselineContentHash(artifact));
});

test('seal includes keyword files in the descriptor', async (t) => {
  const run = await publishedRun(t);
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });
  const files = sealed.descriptor['files'] as Dict[];
  const keyword = files.find((file) => file['kind'] === 'keyword');
  assert.ok(keyword);
  assert.equal(keyword['path'], KEYWORD_FILE);
  assert.equal(
    keyword['target_hash'],
    sha256File(join(run.targetRoot, KEYWORD_FILE)),
  );
});

test('seal refuses an existing baseline directory', async (t) => {
  const run = await publishedRun(t);
  await mkdir(run.baselineDir, { recursive: true });

  assert.throws(
    () =>
      sealAutomationBaseline({
        runDir: run.runDir,
        baselineDir: run.baselineDir,
      }),
    /基线目录已存在/,
  );
});

test('seal refuses an existing sealed artifact', async (t) => {
  const run = await publishedRun(t);
  await writeJson(
    join(run.runDir, 'artifacts', 'automation-baseline-ir.json'),
    { artifact_type: 'automation_baseline_ir' },
  );

  assert.throws(
    () =>
      sealAutomationBaseline({
        runDir: run.runDir,
        baselineDir: run.baselineDir,
      }),
    /基线产物已存在/,
  );
});

test('seal refuses a dry-run publish record', async (t) => {
  const run = await makeRun(t);
  publishAutomationCode({ runDir: run.runDir, targetRoot: run.targetRoot });

  assert.throws(
    () =>
      sealAutomationBaseline({
        runDir: run.runDir,
        baselineDir: run.baselineDir,
      }),
    /未 apply/,
  );
});

test('descriptor content_hash is deterministic ignoring timestamps', async (t) => {
  const run = await publishedRun(t);
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });
  const descriptor = sealed.descriptor;

  const withOtherTimestamp: Dict = {
    ...descriptor,
    sealed_at: '2030-01-01T00:00:00Z',
    created_at: '2030-01-01T00:00:00Z',
    content_hash: OTHER_HASH,
  };
  assert.equal(
    baselineContentHash(withOtherTimestamp),
    descriptor['content_hash'],
  );
});

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

test('verify passes when the baseline and targets match', async (t) => {
  const run = await publishedRun(t);
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });

  const result = verifyAutomationBaseline({
    baselineDir: run.baselineDir,
    targetRoot: run.targetRoot,
  });

  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.deepEqual(result.blockers, []);
  assert.equal(result.descriptorPath, sealed.descriptorPath);
});

test('verify fails when a target file drifts', async (t) => {
  const run = await publishedRun(t);
  sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });
  await writeFile(
    join(run.targetRoot, CODE_FILE),
    '# drifted after seal\n',
    'utf8',
  );

  const result = verifyAutomationBaseline({
    baselineDir: run.baselineDir,
    targetRoot: run.targetRoot,
  });

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.includes(`baseline_target_hash_mismatch: ${CODE_FILE}`));
});

test('verify fails when a target file is missing', async (t) => {
  const run = await publishedRun(t);
  sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });

  const result = verifyAutomationBaseline({
    baselineDir: run.baselineDir,
    targetRoot: join(run.root, 'missing-target-root'),
  });

  assert.equal(result.status, 'fail');
  assert.ok(result.blockers.some((b) => b.startsWith('baseline_target_missing:')));
});

test('verify fails when the descriptor is missing', async (t) => {
  const temp = await tempDir(t);
  const result = verifyAutomationBaseline({ baselineDir: temp.path });
  assert.equal(result.status, 'fail');
  assert.equal(result.descriptorPath, null);
  assert.ok(
    result.blockers.some((b) =>
      b.startsWith('missing_automation_baseline_descriptor:'),
    ),
  );
});

test('verify fails when the descriptor content_hash is tampered', async (t) => {
  const run = await publishedRun(t);
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });
  const descriptor = await readJson(sealed.descriptorPath);
  descriptor['publish_record_hash'] = OTHER_HASH;
  await writeJson(sealed.descriptorPath, descriptor);

  const result = verifyAutomationBaseline({
    baselineDir: run.baselineDir,
    targetRoot: run.targetRoot,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes('automation_baseline_descriptor_hash_mismatch'),
  );
});

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

test('sealed artifact validates against automation-baseline-ir.schema.json', async (t) => {
  const run = await publishedRun(t);
  const sealed = sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: run.baselineDir,
  });
  const artifact = await readJson(sealed.artifactPath);

  const errors = validateArtifact(
    artifact,
    join(SCHEMAS_DIR, 'automation-baseline-ir.schema.json'),
    SCHEMAS_DIR,
  );
  assert.deepEqual(errors, []);
});
