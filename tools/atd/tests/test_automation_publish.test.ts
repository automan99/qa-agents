import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import {
  checkAutomationPublishGate,
  publishAutomationCode,
} from '../automation_publish.js';
import { sealAutomationBaseline } from '../automation_baseline.js';
import { sha256File } from '../common.js';
import { validateArtifact } from '../validate.js';
import { repoPath, tempDir } from './helpers.js';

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
const CHANGE_STAGE_GATES = ['E-C-G1', 'E-C-G2', 'E-C-G3', 'E-C-G4'];

interface PublishFileSpec {
  fixture: string;
  dest: string;
}

const DEFAULT_FILES: PublishFileSpec[] = [
  {
    fixture: join('code', 'tests', 'order', 'test_tc_1.py'),
    dest: 'tests/order/test_tc_1.py',
  },
  {
    fixture: join('code', 'tests', 'order', 'test_tc_2.py'),
    dest: 'tests/order/test_tc_2.py',
  },
];

type Dict = Record<string, unknown>;

interface KeywordSpec {
  id: string;
  path: string;
  /** 默认 implemented。 */
  status?: 'implemented' | 'verified' | 'scaffolded' | 'missing' | 'failed';
  /** 默认 true：写入 automation-plan-ir.items[].keyword_ids。 */
  planned?: boolean;
  /** 默认 true：写入 keyword-ir。 */
  includeInIr?: boolean;
  source?: string;
  /** 覆盖 keyword-ir 中的 implementation_hash；null 表示省略。 */
  implementationHash?: string | null;
}

interface MakeRunOptions {
  files?: PublishFileSpec[];
  keywords?: KeywordSpec[];
  /** `null` 省略评审报告；对象为对默认通过报告的覆盖。 */
  review?: Dict | null;
  /** 默认写入 targetRoot；`null` 显式写 null。 */
  planTargetRoot?: string | null;
  coverage?: Dict | null;
  gates?: string[];
  failedGates?: string[];
}

interface RunHandle {
  root: string;
  runDir: string;
  codeRoot: string;
  targetRoot: string;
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
    project_id: 'P-PUBLISH',
    task_id: 'T-PUBLISH',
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

function coverageIr(obligations: Dict[]): Dict {
  return {
    obligations,
    summary: {
      total: obligations.length,
      designed: 1,
      automated: 1,
      verified: 0,
      by_risk: {
        CRITICAL: { total: 0, verified: 0 },
        HIGH: { total: 0, verified: 0 },
        MEDIUM: { total: 0, verified: 0 },
        LOW: { total: 0, verified: 0 },
      },
    },
  };
}

async function makeRun(
  t: TestContext,
  options: MakeRunOptions = {},
): Promise<RunHandle> {
  const temp = await tempDir(t);
  const root = temp.path;
  const runDir = join(root, 'run');
  const codeRoot = join(runDir, 'workspace', 'code');
  const targetRoot = join(root, 'target');
  const artifactsDir = join(runDir, 'artifacts');
  await mkdir(targetRoot, { recursive: true });

  const files = options.files ?? DEFAULT_FILES;
  const keywords = options.keywords ?? [];
  const artifacts: Dict[] = [];
  const planItems: Dict[] = [];
  for (const file of files) {
    const destination = join(codeRoot, file.dest);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(PUBLISH_FIXTURES, file.fixture), destination);
    const contentHash = sha256File(destination);
    artifacts.push({
      path: file.dest,
      language: 'python',
      framework: 'pytest',
      content_hash: contentHash,
      generated_by: { agent_id: 'test', run_id: null },
      source_case_ids: [],
      keyword_ids: [],
      dependencies: [],
      status: 'generated',
    });
    planItems.push({
      case_id: `TC-${file.dest}`,
      code_artifact: file.dest,
      target_path: file.dest,
      language: 'python',
      framework: 'pytest',
      env_type: 'default',
      testbed: null,
      scenes: ['common'],
      keyword_ids: [],
      shard_id: 'shard-001',
      automation_disposition: 'auto',
      depends_on: [],
    });
  }

  const keywordEntries: Dict[] = [];
  for (const keyword of keywords) {
    const sourcePath = join(runDir, 'workspace', keyword.path);
    const functionName =
      'kw_' + keyword.id.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const source =
      keyword.source ?? `def ${functionName}():\n    return True\n`;
    await mkdir(dirname(sourcePath), { recursive: true });
    await writeFile(sourcePath, source, 'utf8');
    if (keyword.includeInIr === false) continue;
    const implementationHash =
      keyword.implementationHash === undefined
        ? sha256File(sourcePath)
        : keyword.implementationHash;
    keywordEntries.push({
      keyword_id: keyword.id,
      signature: `def ${functionName}() -> bool`,
      path: keyword.path,
      namespace: 'keywords',
      status: keyword.status ?? 'implemented',
      origin: 'generated',
      ...(implementationHash === null
        ? {}
        : { implementation_hash: implementationHash }),
      case_ids: [],
      source_refs: [{}],
    });
  }
  if (keywords.length > 0) {
    await writeJson(join(artifactsDir, 'keyword-ir.json'), {
      ...envelope('keyword_ir'),
      keywords: keywordEntries,
    });
  }
  const plannedKeywordIds = keywords
    .filter((keyword) => keyword.planned !== false)
    .map((keyword) => keyword.id);
  if (planItems.length > 0 && plannedKeywordIds.length > 0) {
    planItems[0]['keyword_ids'] = plannedKeywordIds;
    artifacts[0]['keyword_ids'] = plannedKeywordIds;
  }

  const planTargetRoot =
    options.planTargetRoot === undefined ? targetRoot : options.planTargetRoot;
  await writeJson(join(artifactsDir, 'automation-plan-ir.json'), {
    ...envelope('automation_plan_ir'),
    code_root: 'workspace/code',
    target_root: planTargetRoot,
    items: planItems,
    shards: [],
  });

  await writeJson(join(artifactsDir, 'code-manifest.json'), {
    ...envelope('code_manifest'),
    code_root: 'workspace/code',
    artifacts,
  });

  await writeJson(join(artifactsDir, 'execution-report-ir.json'), {
    ...envelope('execution_report_ir'),
    runs: [],
  });

  if (options.review !== null) {
    await writeJson(join(artifactsDir, 'automation-review-report.json'), {
      ...envelope('automation_review_report'),
      reviewer_role: 'independent-reviewer',
      verdict: 'pass',
      input_manifest_hash: OTHER_HASH,
      findings: [],
      target_artifacts: files.map((file) => file.dest),
      ...(options.review ?? {}),
    });
  }

  if (options.coverage) {
    await writeJson(join(artifactsDir, 'automation-coverage-ir.json'), {
      ...envelope('automation_coverage_ir'),
      ...options.coverage,
    });
  }

  for (const gate of options.gates ?? []) {
    await writeJson(join(runDir, 'gates', `${gate}.json`), {
      gate,
      status: 'pass',
      blockers: [],
      warnings: [],
      checked_at: '2026-12-05T10:00:00Z',
    });
  }
  for (const gate of options.failedGates ?? []) {
    await writeJson(join(runDir, 'gates', `${gate}.json`), {
      gate,
      status: 'fail',
      blockers: ['forced_failure'],
      warnings: [],
      checked_at: '2026-12-05T10:00:00Z',
    });
  }

  return { root, runDir, codeRoot, targetRoot };
}

function targetPath(targetRoot: string, relative: string): string {
  return join(targetRoot, relative);
}

function sealRun(run: RunHandle): void {
  sealAutomationBaseline({
    runDir: run.runDir,
    baselineDir: join(run.root, 'baseline'),
  });
}

async function setArtifactHash(
  runDir: string,
  relativeIndex: number,
  hash: string,
): Promise<void> {
  const path = join(runDir, 'artifacts', 'code-manifest.json');
  const manifest = await readJson(path);
  const artifacts = manifest['artifacts'] as Dict[];
  artifacts[relativeIndex]['content_hash'] = hash;
  await writeJson(path, manifest);
}

/* ------------------------------------------------------------------ */
/* 发布                                                                */
/* ------------------------------------------------------------------ */

test('dry-run records would_copy without touching the target', async (t) => {
  const { runDir, targetRoot } = await makeRun(t);

  const result = publishAutomationCode({ runDir, targetRoot });

  assert.equal(result.applied, false);
  assert.equal(result.copied, 0);
  assert.equal(result.skipped, 0);
  assert.equal(result.conflicts, 0);
  assert.equal(existsSync(targetPath(targetRoot, 'tests/order/test_tc_1.py')), false);
  assert.equal(existsSync(targetPath(targetRoot, 'tests/order/test_tc_2.py')), false);

  const record = await readJson(result.recordPath);
  assert.equal(record['artifact_type'], 'publish_record_ir');
  assert.equal(record['applied'], false);
  assert.deepEqual(
    (record['files'] as Dict[]).map((file) => file['status']),
    ['would_copy', 'would_copy'],
  );
  assert.equal((record['files'] as Dict[])[0]['target_hash'], null);
  assert.deepEqual(record['summary'], {
    total: 2,
    copied: 0,
    skipped: 0,
    would_copy: 2,
    conflicts: 0,
    test_code_copied: 0,
    keyword_copied: 0,
    keyword_skipped: 0,
    keyword_conflicts: 0,
  });
});

test('apply copies files and records target hashes', async (t) => {
  const { runDir, targetRoot, codeRoot } = await makeRun(t);

  const result = publishAutomationCode({ runDir, targetRoot, apply: true });

  assert.equal(result.applied, true);
  assert.equal(result.copied, 2);
  assert.equal(result.skipped, 0);
  assert.equal(result.conflicts, 0);

  const record = await readJson(result.recordPath);
  assert.equal(record['applied'], true);
  assert.equal(record['quality_status'], 'passed');
  for (const file of record['files'] as Dict[]) {
    const relative = String(file['path']);
    const sourceHash = sha256File(join(codeRoot, relative));
    const destination = targetPath(targetRoot, relative);
    assert.equal(existsSync(destination), true);
    assert.equal(sha256File(destination), sourceHash);
    assert.equal(file['status'], 'copied');
    assert.equal(file['source_hash'], sourceHash);
    assert.equal(file['target_hash'], sourceHash);
  }
  assert.deepEqual(record['summary'], {
    total: 2,
    copied: 2,
    skipped: 0,
    would_copy: 0,
    conflicts: 0,
    test_code_copied: 2,
    keyword_copied: 0,
    keyword_skipped: 0,
    keyword_conflicts: 0,
  });
});

test('identical existing target file is skipped and not rewritten', async (t) => {
  const { runDir, targetRoot } = await makeRun(t);
  for (const file of DEFAULT_FILES) {
    const destination = targetPath(targetRoot, file.dest);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(PUBLISH_FIXTURES, file.fixture), destination);
  }
  const before = statSync(targetPath(targetRoot, DEFAULT_FILES[0].dest)).ino;

  const result = publishAutomationCode({ runDir, targetRoot, apply: true });

  assert.equal(result.copied, 0);
  assert.equal(result.skipped, 2);
  assert.equal(result.conflicts, 0);
  assert.equal(
    statSync(targetPath(targetRoot, DEFAULT_FILES[0].dest)).ino,
    before,
  );
  const record = await readJson(result.recordPath);
  for (const file of record['files'] as Dict[]) {
    assert.equal(file['status'], 'skipped');
    assert.equal(typeof file['target_hash'], 'string');
  }
});

test('different existing target file is a conflict and is not overwritten', async (t) => {
  const { runDir, targetRoot } = await makeRun(t);
  const conflictPath = targetPath(targetRoot, DEFAULT_FILES[0].dest);
  await mkdir(dirname(conflictPath), { recursive: true });
  await writeFile(conflictPath, '# local changes\n', 'utf8');

  assert.throws(
    () => publishAutomationCode({ runDir, targetRoot, apply: true }),
    /目标冲突/,
  );

  assert.equal(await readFile(conflictPath, 'utf8'), '# local changes\n');
  const record = await readJson(
    join(runDir, 'artifacts', 'publish-record-ir.json'),
  );
  const statuses = (record['files'] as Dict[]).map((file) => file['status']);
  assert.ok(statuses.includes('conflict'));
  assert.equal(record['summary'] ? (record['summary'] as Dict)['conflicts'] : 0, 1);
});

test('source hash mismatch rejects the publish before any copy', async (t) => {
  const { runDir, targetRoot } = await makeRun(t);
  await setArtifactHash(runDir, 0, OTHER_HASH);

  assert.throws(
    () => publishAutomationCode({ runDir, targetRoot, apply: true }),
    /哈希不匹配/,
  );

  assert.equal(existsSync(targetPath(targetRoot, DEFAULT_FILES[0].dest)), false);
  assert.equal(existsSync(targetPath(targetRoot, DEFAULT_FILES[1].dest)), false);
  assert.equal(
    existsSync(join(runDir, 'artifacts', 'publish-record-ir.json')),
    false,
  );
});

test('targetRoot inside codeRoot is rejected', async (t) => {
  const { runDir, codeRoot } = await makeRun(t);

  assert.throws(
    () =>
      publishAutomationCode({
        runDir,
        targetRoot: join(codeRoot, 'target'),
      }),
    /codeRoot/,
  );
});

test('targetRoot outside ATD_ALLOWED_ROOTS is rejected', async (t) => {
  const { root, runDir, targetRoot } = await makeRun(t);
  const previous = process.env.ATD_ALLOWED_ROOTS;
  process.env.ATD_ALLOWED_ROOTS = join(root, 'allowed-only');
  try {
    assert.throws(
      () => publishAutomationCode({ runDir, targetRoot }),
      /允许的根目录/,
    );
  } finally {
    if (previous === undefined) delete process.env.ATD_ALLOWED_ROOTS;
    else process.env.ATD_ALLOWED_ROOTS = previous;
  }
});

test('missing or failed review report rejects the publish', async (t) => {
  const missing = await makeRun(t, { review: null });
  assert.throws(
    () => publishAutomationCode({ runDir: missing.runDir, targetRoot: missing.targetRoot }),
    /评审报告/,
  );

  const failed = await makeRun(t, { review: { verdict: 'fail' } });
  assert.throws(
    () => publishAutomationCode({ runDir: failed.runDir, targetRoot: failed.targetRoot }),
    /评审结论不是 pass/,
  );
});

test('targetRoot falls back to automation-plan-ir.target_root', async (t) => {
  const { runDir } = await makeRun(t);
  const result = publishAutomationCode({ runDir, apply: true });
  assert.equal(result.copied, 2);
});

test('missing targetRoot and plan target_root is rejected', async (t) => {
  const { runDir } = await makeRun(t, { planTargetRoot: null });
  assert.throws(() => publishAutomationCode({ runDir }), /target_root/);
});

/* ------------------------------------------------------------------ */
/* 关键字发布                                                          */
/* ------------------------------------------------------------------ */

test('planned implemented keyword is copied and recorded as kind keyword', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, {
    keywords: [{ id: 'KW-LOGIN', path: 'keywords/order/login.py' }],
  });

  const result = publishAutomationCode({ runDir, targetRoot, apply: true });
  assert.equal(result.copied, 3);

  const record = await readJson(result.recordPath);
  const files = record['files'] as Dict[];
  const keyword = files.find((file) => file['kind'] === 'keyword');
  assert.ok(keyword, 'expected a keyword file entry');
  assert.equal(keyword['path'], 'keywords/order/login.py');
  assert.equal(keyword['status'], 'copied');
  assert.equal(
    keyword['target_hash'],
    sha256File(join(targetRoot, 'keywords/order/login.py')),
  );
  assert.equal(
    files.filter((file) => file['kind'] === 'test_code').length,
    2,
  );

  const summary = record['summary'] as Dict;
  assert.equal(summary['test_code_copied'], 2);
  assert.equal(summary['keyword_copied'], 1);
  assert.equal(summary['keyword_skipped'], 0);
  assert.equal(summary['keyword_conflicts'], 0);
});

test('planned but scaffolded keyword rejects the publish before any copy', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, {
    keywords: [
      { id: 'KW-LOGIN', path: 'keywords/order/login.py', status: 'scaffolded' },
    ],
  });

  assert.throws(
    () => publishAutomationCode({ runDir, targetRoot, apply: true }),
    /keyword not implemented: KW-LOGIN/,
  );
  assert.equal(existsSync(join(targetRoot, 'keywords/order/login.py')), false);
  assert.equal(existsSync(join(targetRoot, DEFAULT_FILES[0].dest)), false);
});

test('planned keyword missing from keyword-ir is rejected', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, {
    keywords: [
      { id: 'KW-LOGIN', path: 'keywords/order/login.py', includeInIr: false },
    ],
  });

  assert.throws(
    () => publishAutomationCode({ runDir, targetRoot }),
    /planned keyword missing from keyword-ir/,
  );
});

test('keyword implementation hash mismatch is rejected', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, {
    keywords: [
      {
        id: 'KW-LOGIN',
        path: 'keywords/order/login.py',
        implementationHash: OTHER_HASH,
      },
    ],
  });

  assert.throws(
    () => publishAutomationCode({ runDir, targetRoot }),
    /keyword implementation hash mismatch/,
  );
});

test('unplanned keyword files are not published', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, {
    keywords: [
      {
        id: 'KW-UNPLANNED',
        path: 'keywords/order/unused.py',
        planned: false,
      },
    ],
  });

  const result = publishAutomationCode({ runDir, targetRoot, apply: true });

  assert.equal(result.copied, 2);
  assert.equal(existsSync(join(targetRoot, 'keywords/order/unused.py')), false);
  const record = await readJson(result.recordPath);
  assert.equal(
    (record['files'] as Dict[]).some((file) => file['kind'] === 'keyword'),
    false,
  );
  const summary = record['summary'] as Dict;
  assert.equal(summary['keyword_copied'], 0);
});

test('identical existing keyword target file is skipped', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, {
    keywords: [{ id: 'KW-LOGIN', path: 'keywords/order/login.py' }],
  });
  const destination = join(targetRoot, 'keywords/order/login.py');
  await mkdir(dirname(destination), { recursive: true });
  await cp(join(runDir, 'workspace', 'keywords/order/login.py'), destination);

  const result = publishAutomationCode({ runDir, targetRoot, apply: true });
  const record = await readJson(result.recordPath);
  const keyword = (record['files'] as Dict[]).find(
    (file) => file['kind'] === 'keyword',
  );
  assert.equal(keyword?.['status'], 'skipped');
  assert.equal((record['summary'] as Dict)['keyword_skipped'], 1);
});

/* ------------------------------------------------------------------ */
/* E-G5                                                                */
/* ------------------------------------------------------------------ */

test('E-G5 passes with stage gates, applied publish, sealed baseline, and verified coverage', async (t) => {
  const run = await makeRun(t, {
    gates: STAGE_GATES,
    coverage: coverageIr([
      {
        obligation_id: 'OB-1',
        risk_level: 'HIGH',
        verified: true,
        disposition: 'covered',
      },
    ]),
  });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);

  const gate = checkAutomationPublishGate(run.runDir);

  assert.equal(gate.gate, 'E-G5');
  assert.equal(gate.status, 'pass');
  assert.deepEqual(gate.blockers, []);
  assert.equal(typeof gate.checked_at, 'string');
});

test('E-G5 accepts the change gate family E-C-G1..E-C-G4', async (t) => {
  const run = await makeRun(t, {
    gates: CHANGE_STAGE_GATES,
  });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);

  const gate = checkAutomationPublishGate(run.runDir);
  assert.equal(gate.status, 'pass');
});

test('E-G5 fails when neither stage gate family is complete', async (t) => {
  const run = await makeRun(t, {
    gates: ['E-G1', 'E-G2'],
    failedGates: ['E-G3'],
  });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);

  const gate = checkAutomationPublishGate(run.runDir);
  assert.equal(gate.status, 'fail');
  assert.ok(
    gate.blockers.some((blocker) =>
      blocker.startsWith('stage_gates_not_passed:'),
    ),
  );
});

test('E-G5 fails without a sealed baseline and passes after sealing', async (t) => {
  const run = await makeRun(t, { gates: STAGE_GATES });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });

  const before = checkAutomationPublishGate(run.runDir);
  assert.equal(before.status, 'fail');
  assert.ok(before.blockers.includes('missing_automation_baseline_ir'));

  sealRun(run);

  const after = checkAutomationPublishGate(run.runDir);
  assert.equal(after.status, 'pass', after.blockers.join('; '));
});

test('E-G5 blocks a planned scaffolded keyword', async (t) => {
  const run = await makeRun(t, {
    gates: STAGE_GATES,
    keywords: [{ id: 'KW-LOGIN', path: 'keywords/order/login.py' }],
  });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);

  // 封存后把关键字降级为骨架状态，模拟实现回退。
  const keywordIrPath = join(run.runDir, 'artifacts', 'keyword-ir.json');
  const keywordIr = await readJson(keywordIrPath);
  (keywordIr['keywords'] as Dict[])[0]['status'] = 'scaffolded';
  await writeJson(keywordIrPath, keywordIr);

  const gate = checkAutomationPublishGate(run.runDir);
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('keyword_not_implemented: KW-LOGIN'));
});

test('E-G5 fails on a dry-run publish record and warns', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, { gates: STAGE_GATES });
  publishAutomationCode({ runDir, targetRoot });

  const gate = checkAutomationPublishGate(runDir);
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('publish_record_not_applied'));
  assert.ok(gate.warnings.includes('publish_record_dry_run'));
});

test('E-G5 fails when the publish record contains a conflict entry', async (t) => {
  const { runDir, targetRoot } = await makeRun(t, { gates: STAGE_GATES });
  const conflictPath = targetPath(targetRoot, DEFAULT_FILES[0].dest);
  await mkdir(dirname(conflictPath), { recursive: true });
  await writeFile(conflictPath, '# local changes\n', 'utf8');
  assert.throws(
    () => publishAutomationCode({ runDir, targetRoot, apply: true }),
    /目标冲突/,
  );

  const gate = checkAutomationPublishGate(runDir);
  assert.equal(gate.status, 'fail');
  assert.ok(
    gate.blockers.some((blocker) =>
      blocker.startsWith('publish_file_not_applied:'),
    ),
  );
});

test('E-G5 fails when a published target hash drifts after sealing', async (t) => {
  const run = await makeRun(t, { gates: STAGE_GATES });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);
  await writeFile(
    targetPath(run.targetRoot, DEFAULT_FILES[0].dest),
    '# edited after publish\n',
    'utf8',
  );

  const gate = checkAutomationPublishGate(run.runDir);
  assert.equal(gate.status, 'fail');
  assert.ok(
    gate.blockers.includes(
      `publish_target_hash_drift: ${DEFAULT_FILES[0].dest}`,
    ),
  );
});

test('E-G5 fails on unverified HIGH coverage without a waiver', async (t) => {
  const run = await makeRun(t, {
    gates: STAGE_GATES,
    coverage: coverageIr([
      {
        obligation_id: 'OB-HIGH',
        risk_level: 'HIGH',
        verified: false,
        disposition: 'pending',
      },
    ]),
  });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);

  const gate = checkAutomationPublishGate(run.runDir);
  assert.equal(gate.status, 'fail');
  assert.ok(gate.blockers.includes('coverage_unverified: OB-HIGH'));
});

test('E-G5 passes when unverified HIGH coverage is waived', async (t) => {
  const run = await makeRun(t, {
    gates: STAGE_GATES,
    coverage: coverageIr([
      {
        obligation_id: 'OB-HIGH',
        risk_level: 'HIGH',
        verified: false,
        disposition: 'waived',
      },
    ]),
  });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);

  const gate = checkAutomationPublishGate(run.runDir);
  assert.equal(gate.status, 'pass');
});

test('E-G5 warns but passes on unverified low-risk coverage', async (t) => {
  const run = await makeRun(t, {
    gates: STAGE_GATES,
    coverage: coverageIr([
      {
        obligation_id: 'OB-LOW',
        risk_level: 'LOW',
        verified: false,
        disposition: 'pending',
      },
    ]),
  });
  publishAutomationCode({
    runDir: run.runDir,
    targetRoot: run.targetRoot,
    apply: true,
  });
  sealRun(run);

  const gate = checkAutomationPublishGate(run.runDir);
  assert.equal(gate.status, 'pass');
  assert.ok(gate.warnings.includes('coverage_unverified_low_risk: OB-LOW'));
});

test('E-G5 fails on a missing or failed review report', async (t) => {
  const missing = await makeRun(t, { gates: STAGE_GATES, review: null });
  // 评审缺失时 publish 会拒绝；直接伪造记录以单独验证门禁分支。
  await writeJson(join(missing.runDir, 'artifacts', 'publish-record-ir.json'), {
    ...envelope('publish_record_ir'),
    target_root: missing.targetRoot,
    applied: true,
    files: [],
    summary: {
      total: 0,
      copied: 0,
      skipped: 0,
      would_copy: 0,
      conflicts: 0,
    },
  });
  const missingGate = checkAutomationPublishGate(missing.runDir);
  assert.equal(missingGate.status, 'fail');
  assert.ok(missingGate.blockers.includes('missing_automation_review_report'));

  const failed = await makeRun(t, {
    gates: STAGE_GATES,
    review: { verdict: 'fail' },
  });
  // 评审失败时 publish 会拒绝；直接伪造记录以单独验证门禁分支。
  await writeJson(join(failed.runDir, 'artifacts', 'publish-record-ir.json'), {
    ...envelope('publish_record_ir'),
    target_root: failed.targetRoot,
    applied: true,
    files: [],
    summary: {
      total: 0,
      copied: 0,
      skipped: 0,
      would_copy: 0,
      conflicts: 0,
    },
  });
  const failedGate = checkAutomationPublishGate(failed.runDir);
  assert.equal(failedGate.status, 'fail');
  assert.ok(
    failedGate.blockers.some((blocker) =>
      blocker.startsWith('review_verdict_not_pass:'),
    ),
  );
});

/* ------------------------------------------------------------------ */
/* 记录与确定性                                                        */
/* ------------------------------------------------------------------ */

test('publish record validates against publish-record-ir.schema.json', async (t) => {
  const { runDir, targetRoot } = await makeRun(t);
  const result = publishAutomationCode({ runDir, targetRoot });
  const record = await readJson(result.recordPath);

  const errors = validateArtifact(
    record,
    join(SCHEMAS_DIR, 'publish-record-ir.schema.json'),
    SCHEMAS_DIR,
  );
  assert.deepEqual(errors, []);
});

test('publish record hash is deterministic ignoring created_at', async (t) => {
  const { runDir, targetRoot } = await makeRun(t);

  const first = publishAutomationCode({ runDir, targetRoot });
  const second = publishAutomationCode({ runDir, targetRoot });

  assert.equal(first.record['content_hash'], second.record['content_hash']);
  assert.equal(first.record['artifact_id'], second.record['artifact_id']);

  const strip = (record: Dict): Dict => {
    const copy: Dict = { ...record };
    delete copy['content_hash'];
    delete copy['created_at'];
    return copy;
  };
  assert.deepEqual(strip(first.record), strip(second.record));
});
