import assert from 'node:assert/strict';
import { cpSync, existsSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { readJson, repoPath, runCli, tempDir } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
);

const ENV_FIXTURES = join(FIXTURES, 'environment');
const CASE_SET_FIXTURES = join(FIXTURES, 'case-set');
const KEYWORD_FIXTURES = join(FIXTURES, 'keywords');

const CREATE_ID = 'KW-order-checkout-create';
const CREATE_PATH = join(
  'workspace',
  'keywords',
  'order',
  'checkout',
  'create.py',
);

async function copyCaseSet(
  t: { after: (fn: () => void | Promise<void>) => void },
  name: string,
): Promise<string> {
  const dir = await tempDir(t);
  const root = join(dir.path, 'case-set');
  cpSync(join(CASE_SET_FIXTURES, name), root, { recursive: true });
  return root;
}

/** 建立带 keyword-ir 的最小运行目录。 */
async function makeKeywordRun(
  t: { after: (fn: () => void | Promise<void>) => void },
  irFixture = 'keyword-ir.json',
): Promise<string> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await copyFile(
    join(KEYWORD_FIXTURES, irFixture),
    join(runDir, 'artifacts', 'keyword-ir.json'),
  );
  return runDir;
}

function keywordEntry(
  ir: Record<string, any>,
  keywordId: string,
): Record<string, any> {
  const entry = (ir['keywords'] as Array<Record<string, any>>).find(
    (item) => item['keyword_id'] === keywordId,
  );
  assert.ok(entry, `keyword-ir missing ${keywordId}`);
  return entry as Record<string, any>;
}

test('import-environment-profile writes an artifact validate accepts', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');

  const result = await runCli([
    'import-environment-profile',
    '--run-dir',
    runDir,
    '--project',
    'PROJ-1',
    '--file',
    join(ENV_FIXTURES, 'valid.yaml'),
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);

  const profilePath = join(runDir, 'artifacts', 'environment-profile-ir.json');
  assert.equal(existsSync(profilePath), true);
  const profile = (await readJson(profilePath)) as Record<string, any>;
  assert.equal(profile['artifact_type'], 'environment_profile_ir');

  const validate = await runCli(['validate', '--run-dir', runDir]);
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);

  // --dry-run 只计算，不写任何产物。
  const dryRunDir = join(dir.path, 'dry-run');
  const dry = await runCli([
    'import-environment-profile',
    '--run-dir',
    dryRunDir,
    '--project',
    'PROJ-1',
    '--file',
    join(ENV_FIXTURES, 'valid.yaml'),
    '--dry-run',
    '--json',
  ]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(existsSync(join(dryRunDir, 'artifacts')), false);
});

test('create-case-set-manifest writes and validate accepts it', async (t) => {
  const root = await copyCaseSet(t, 'yaml-only');

  const create = await runCli([
    'create-case-set-manifest',
    '--source-root',
    root,
    '--json',
  ]);
  assert.equal(create.status, 0, create.stderr);

  const manifestPath = join(root, 'case-set-manifest.json');
  assert.equal(existsSync(manifestPath), true);
  const manifest = (await readJson(manifestPath)) as Record<string, any>;
  assert.equal(manifest['source_format'], 'yaml');
  assert.equal(manifest['case_count'], 2);

  const validate = await runCli([
    'validate-case-set-manifest',
    '--source-root',
    root,
    '--json',
  ]);
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
});

test('dual-source case sets exit 1 on create and validate', async (t) => {
  const dual = await copyCaseSet(t, 'dual-source');
  const create = await runCli([
    'create-case-set-manifest',
    '--source-root',
    dual,
    '--json',
  ]);
  assert.equal(create.status, 1);

  // 先写入 yaml 清单，再放入 JSON 用例源，校验应报 E_DUAL_SOURCE。
  const mixed = await copyCaseSet(t, 'yaml-only');
  const seeded = await runCli([
    'create-case-set-manifest',
    '--source-root',
    mixed,
  ]);
  assert.equal(seeded.status, 0, seeded.stderr);
  await writeFile(
    join(mixed, 'cases.json'),
    JSON.stringify([{ case_code: 'TC_MIXED_JSON_001' }], null, 2) + '\n',
    'utf8',
  );

  const validate = await runCli([
    'validate-case-set-manifest',
    '--source-root',
    mixed,
    '--json',
  ]);
  assert.equal(validate.status, 1);
  assert.match(validate.stdout, /E_DUAL_SOURCE/);
});

test('scaffold-keyword writes a skeleton and verify decides stub vs implementation', async (t) => {
  const runDir = await makeKeywordRun(t);
  const keywordPath = join(runDir, CREATE_PATH);

  const scaffold = await runCli([
    'scaffold-keyword',
    '--run-dir',
    runDir,
    '--keyword-id',
    CREATE_ID,
    '--json',
  ]);
  assert.equal(scaffold.status, 0, scaffold.stderr);
  assert.equal(existsSync(keywordPath), true);

  const irPath = join(runDir, 'artifacts', 'keyword-ir.json');
  const ir = (await readJson(irPath)) as Record<string, any>;
  assert.equal(keywordEntry(ir, CREATE_ID)['status'], 'scaffolded');

  const stub = await runCli([
    'verify-keyword',
    '--run-dir',
    runDir,
    '--keyword-id',
    CREATE_ID,
    '--json',
  ]);
  assert.equal(stub.status, 1);

  await copyFile(join(KEYWORD_FIXTURES, 'impl', 'create.py'), keywordPath);
  const implemented = await runCli([
    'verify-keyword',
    '--run-dir',
    runDir,
    '--keyword-id',
    CREATE_ID,
    '--json',
  ]);
  assert.equal(
    implemented.status,
    0,
    implemented.stdout + implemented.stderr,
  );
  const after = (await readJson(irPath)) as Record<string, any>;
  assert.equal(keywordEntry(after, CREATE_ID)['status'], 'implemented');
});

test('verify-keyword --dry-run writes no keyword-ir changes', async (t) => {
  const runDir = await makeKeywordRun(t);
  const keywordPath = join(runDir, CREATE_PATH);
  await mkdir(dirname(keywordPath), { recursive: true });
  await copyFile(join(KEYWORD_FIXTURES, 'impl', 'create.py'), keywordPath);

  const irPath = join(runDir, 'artifacts', 'keyword-ir.json');
  const before = await readFile(irPath, 'utf8');

  const verify = await runCli([
    'verify-keyword',
    '--run-dir',
    runDir,
    '--keyword-id',
    CREATE_ID,
    '--dry-run',
    '--json',
  ]);
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  assert.equal(await readFile(irPath, 'utf8'), before);
});

test('verify-keyword --with-execution promotes to verified on passing evidence', async (t) => {
  const runDir = await makeKeywordRun(t);
  const keywordPath = join(runDir, CREATE_PATH);
  await mkdir(dirname(keywordPath), { recursive: true });
  await copyFile(join(KEYWORD_FIXTURES, 'impl', 'create.py'), keywordPath);
  await writeFile(
    join(runDir, 'artifacts', 'execution-report-ir.json'),
    JSON.stringify(
      {
        artifact_type: 'execution_report_ir',
        runs: [
          {
            run_id: 'RUN-001',
            finished_at: '2026-12-05T10:00:00Z',
            results: [{ case_id: 'TC-ORDER-001', status: 'passed' }],
          },
        ],
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const verify = await runCli([
    'verify-keyword',
    '--run-dir',
    runDir,
    '--keyword-id',
    CREATE_ID,
    '--with-execution',
    '--json',
  ]);
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);

  const payload = JSON.parse(verify.stdout) as Record<string, any>;
  assert.equal(payload['results'][0]['status'], 'verified');
  assert.equal(payload['results'][0]['promoted_to_verified'], true);
  assert.deepEqual(payload['results'][0]['execution_evidence'], [
    'RUN-001/TC-ORDER-001',
  ]);

  const irPath = join(runDir, 'artifacts', 'keyword-ir.json');
  const ir = (await readJson(irPath)) as Record<string, any>;
  assert.equal(keywordEntry(ir, CREATE_ID)['status'], 'verified');
});

test('asset commands fail on missing inputs and unsafe paths', async (t) => {
  const dir = await tempDir(t);

  const missingProfile = await runCli([
    'import-environment-profile',
    '--run-dir',
    join(dir.path, 'run'),
    '--project',
    'PROJ-1',
    '--file',
    join(ENV_FIXTURES, 'does-not-exist.yaml'),
    '--json',
  ]);
  assert.equal(missingProfile.status, 1);

  const unknownKeyword = await makeKeywordRun(t);
  const missingId = await runCli([
    'scaffold-keyword',
    '--run-dir',
    unknownKeyword,
    '--keyword-id',
    'KW-does-not-exist',
    '--json',
  ]);
  assert.equal(missingId.status, 1);

  const escaped = await makeKeywordRun(t, join('escape', 'keyword-ir.json'));
  const unsafe = await runCli([
    'scaffold-keyword',
    '--run-dir',
    escaped,
    '--keyword-id',
    CREATE_ID,
    '--json',
  ]);
  assert.equal(unsafe.status, 1);
  assert.match(unsafe.stderr, /关键字路径必须位于 keywordsRoot 内/);
});
