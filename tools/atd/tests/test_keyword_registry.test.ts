import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { sha256File, sha256Text } from '../common.js';
import { scaffoldKeyword, verifyKeyword } from '../keyword_registry.js';
import { repoPath } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'keywords',
);

const CREATE_ID = 'KW-order-checkout-create';
const CANCEL_ID = 'KW-order-cancel';
const STOCK_ID = 'KW-inventory-check';
const CREATE_PATH = 'keywords/order/checkout/create.py';
const CANCEL_PATH = 'keywords/order/cancel.py';
const STOCK_PATH = 'keywords/inventory/stock.py';

const EXPECTED_CREATE_SKELETON =
  'from __future__ import annotations\n' +
  '\n' +
  '\n' +
  'async def create_order(lingce, payload: dict) -> dict:\n' +
  '    raise NotImplementedError("待实现：KW-order-checkout-create")\n';

interface RunContext {
  runDir: string;
  keywordsRoot: string;
  keywordIrPath: string;
}

async function makeRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<RunContext> {
  const runDir = await mkdtemp(join(tmpdir(), 'atd-keywords-'));
  t.after(async () => {
    await rm(runDir, { recursive: true, force: true });
  });
  const artifacts = join(runDir, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(
    join(FIXTURES, 'keyword-ir.json'),
    join(artifacts, 'keyword-ir.json'),
  );
  return {
    runDir,
    keywordsRoot: join(runDir, 'workspace'),
    keywordIrPath: join(artifacts, 'keyword-ir.json'),
  };
}

async function readIr(path: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, any>;
}

async function writeIr(
  path: string,
  ir: Record<string, any>,
): Promise<void> {
  await writeFile(path, JSON.stringify(ir, null, 2) + '\n', 'utf8');
}

/** 写一个最小 execution-report-ir，runs 顺序即写入顺序。 */
async function writeExecutionReport(
  runDir: string,
  runs: Array<Record<string, any>>,
): Promise<void> {
  await writeFile(
    join(runDir, 'artifacts', 'execution-report-ir.json'),
    JSON.stringify({ artifact_type: 'execution_report_ir', runs }, null, 2) +
      '\n',
    'utf8',
  );
}

async function writeFlakeReport(
  runDir: string,
  cases: Array<Record<string, any>>,
): Promise<void> {
  await writeFile(
    join(runDir, 'artifacts', 'flake-report-ir.json'),
    JSON.stringify(
      { artifact_type: 'flake_report_ir', cases, summary: {} },
      null,
      2,
    ) + '\n',
    'utf8',
  );
}

function executionRun(
  runId: string,
  finishedAt: string,
  results: Array<{ case_id: string; status: string }>,
): Record<string, any> {
  return { run_id: runId, finished_at: finishedAt, results };
}

function entryOf(
  ir: Record<string, any>,
  keywordId: string,
): Record<string, any> {
  const entry = (ir['keywords'] as Array<Record<string, any>>).find(
    (item) => item['keyword_id'] === keywordId,
  );
  assert.ok(entry, `keyword-ir missing ${keywordId}`);
  return entry as Record<string, any>;
}

async function placeFixture(
  fixture: string,
  target: string,
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(FIXTURES, fixture), target);
}

test('scaffold creates a skeleton file and marks the entry scaffolded', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);

  const result = scaffoldKeyword({ runDir, keywordId: CREATE_ID });
  const targetPath = join(keywordsRoot, CREATE_PATH);

  assert.equal(result.keywordPath, targetPath);
  assert.ok(existsSync(targetPath));
  assert.equal(await readFile(targetPath, 'utf8'), EXPECTED_CREATE_SKELETON);
  assert.equal(result.entry['status'], 'scaffolded');
  assert.equal(result.entry['path'], CREATE_PATH);
  assert.equal(result.entry['implementation_hash'], sha256File(targetPath));

  const ir = await readIr(keywordIrPath);
  const entry = entryOf(ir, CREATE_ID);
  assert.equal(entry['status'], 'scaffolded');
  assert.equal(entry['implementation_hash'], sha256File(targetPath));
});

test('scaffold never overwrites an existing file', async (t) => {
  const { runDir, keywordsRoot } = await makeRun(t);
  const targetPath = join(keywordsRoot, CREATE_PATH);
  await placeFixture('existing/create.py', targetPath);
  const before = await readFile(targetPath, 'utf8');

  const result = scaffoldKeyword({ runDir, keywordId: CREATE_ID });
  assert.equal(await readFile(targetPath, 'utf8'), before);
  // 已实现文件不是骨架，missing 保持原状，交给 verify 判定。
  assert.equal(result.entry['status'], 'missing');

  // 已存在的骨架则把 missing 提升为 scaffolded，同样不覆盖。
  const cancelPath = join(keywordsRoot, CANCEL_PATH);
  await placeFixture('stub/cancel.py', cancelPath);
  const cancelBefore = await readFile(cancelPath, 'utf8');
  const cancel = scaffoldKeyword({ runDir, keywordId: CANCEL_ID });
  assert.equal(await readFile(cancelPath, 'utf8'), cancelBefore);
  assert.equal(cancel.entry['status'], 'scaffolded');
});

test('verify marks a real implementation implemented and updates the hash', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  const targetPath = join(keywordsRoot, CREATE_PATH);
  await placeFixture('impl/create.py', targetPath);

  const result = verifyKeyword({ runDir, keywordId: CREATE_ID });

  assert.equal(result.results.length, 1);
  assert.deepEqual(result.results[0], {
    keyword_id: CREATE_ID,
    path: CREATE_PATH,
    status: 'implemented',
    errors: [],
  });

  const entry = entryOf(await readIr(keywordIrPath), CREATE_ID);
  assert.equal(entry['status'], 'implemented');
  assert.equal(entry['implementation_hash'], sha256File(targetPath));
});

test('verify keeps NotImplementedError implementations failed', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  await placeFixture('stub/create.py', join(keywordsRoot, CREATE_PATH));

  const result = verifyKeyword({ runDir, keywordId: CREATE_ID });

  assert.equal(result.results[0].status, 'failed');
  assert.ok(
    result.results[0].errors.some((error) => error.includes('not_implemented')),
  );
  const entry = entryOf(await readIr(keywordIrPath), CREATE_ID);
  assert.equal(entry['status'], 'failed');
  assert.notEqual(entry['status'], 'verified');
});

test('verify reports a missing keyword file', async (t) => {
  const { runDir, keywordIrPath } = await makeRun(t);

  const result = verifyKeyword({ runDir, keywordId: CREATE_ID });

  assert.deepEqual(result.results, [
    {
      keyword_id: CREATE_ID,
      path: CREATE_PATH,
      status: 'missing',
      errors: [`missing_file: ${CREATE_PATH}`],
    },
  ]);
  const entry = entryOf(await readIr(keywordIrPath), CREATE_ID);
  assert.equal(entry['status'], 'missing');
  assert.equal('implementation_hash' in entry, false);
});

test('paths escaping keywordsRoot are rejected', async (t) => {
  const { runDir, keywordIrPath } = await makeRun(t);
  await copyFile(join(FIXTURES, 'escape', 'keyword-ir.json'), keywordIrPath);

  assert.throws(
    () => scaffoldKeyword({ runDir, keywordId: CREATE_ID }),
    /关键字路径必须位于 keywordsRoot 内/,
  );
  assert.throws(
    () => verifyKeyword({ runDir, keywordId: CREATE_ID }),
    /关键字路径必须位于 keywordsRoot 内/,
  );
});

test('apply: false writes neither the keyword file nor keyword-ir', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  const irBefore = await readFile(keywordIrPath, 'utf8');
  const targetPath = join(keywordsRoot, CREATE_PATH);

  const scaffold = scaffoldKeyword({
    runDir,
    keywordId: CREATE_ID,
    apply: false,
  });

  assert.equal(existsSync(targetPath), false);
  assert.equal(await readFile(keywordIrPath, 'utf8'), irBefore);
  assert.equal(scaffold.entry['status'], 'scaffolded');
  assert.equal(
    scaffold.entry['implementation_hash'],
    sha256Text(EXPECTED_CREATE_SKELETON),
  );

  // verify 的干跑同样不落盘。
  await placeFixture('impl/create.py', targetPath);
  const verify = verifyKeyword({
    runDir,
    keywordId: CREATE_ID,
    apply: false,
  });
  assert.equal(verify.results[0].status, 'implemented');
  assert.equal(await readFile(keywordIrPath, 'utf8'), irBefore);
  assert.equal(entryOf(await readIr(keywordIrPath), CREATE_ID)['status'], 'missing');
});

test('scaffold and verify are idempotent', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  const targetPath = join(keywordsRoot, CREATE_PATH);

  const first = scaffoldKeyword({ runDir, keywordId: CREATE_ID });
  const content = await readFile(targetPath, 'utf8');
  const hash = sha256File(targetPath);
  const irAfterFirst = await readIr(keywordIrPath);

  const second = scaffoldKeyword({ runDir, keywordId: CREATE_ID });
  assert.equal(await readFile(targetPath, 'utf8'), content);
  assert.equal(sha256File(targetPath), hash);
  assert.deepEqual(second.entry, first.entry);
  assert.deepEqual(await readIr(keywordIrPath), irAfterFirst);

  await placeFixture('impl/create.py', targetPath);
  const verifyFirst = verifyKeyword({ runDir, keywordId: CREATE_ID });
  const irAfterVerify = await readIr(keywordIrPath);
  const verifySecond = verifyKeyword({ runDir, keywordId: CREATE_ID });

  assert.deepEqual(verifySecond.results, verifyFirst.results);
  assert.deepEqual(await readIr(keywordIrPath), irAfterVerify);
  assert.equal(verifySecond.results[0].status, 'implemented');
});

test('scaffold preserves other entries and case_ids', async (t) => {
  const { runDir, keywordIrPath } = await makeRun(t);
  const before = await readIr(keywordIrPath);

  scaffoldKeyword({ runDir, keywordId: CREATE_ID });
  const after = await readIr(keywordIrPath);

  assert.deepEqual(entryOf(after, CREATE_ID)['case_ids'], ['TC-ORDER-001']);
  assert.deepEqual(entryOf(after, CREATE_ID)['source_refs'], []);
  assert.deepEqual(
    entryOf(after, CANCEL_ID),
    entryOf(before, CANCEL_ID),
  );
  assert.deepEqual(
    entryOf(after, STOCK_ID),
    entryOf(before, STOCK_ID),
  );
  assert.equal(after['keywords'].length, before['keywords'].length);
});

test('verify checks every entry when keywordId is omitted', async (t) => {
  const { runDir, keywordsRoot } = await makeRun(t);
  await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));
  await placeFixture('impl/cancel.py', join(keywordsRoot, CANCEL_PATH));

  const result = verifyKeyword({ runDir });

  assert.deepEqual(
    result.results.map((item) => item.keyword_id),
    [CREATE_ID, CANCEL_ID, STOCK_ID],
  );
  assert.deepEqual(
    result.results.map((item) => item.status),
    ['implemented', 'implemented', 'missing'],
  );
  assert.deepEqual(result.results[2].errors, [
    `missing_file: ${STOCK_PATH}`,
  ]);
});

test('with execution promotes to verified when the latest run passed every referenced case', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  const targetPath = join(keywordsRoot, CREATE_PATH);
  await placeFixture('impl/create.py', targetPath);
  await writeExecutionReport(runDir, [
    executionRun('RUN-001', '2026-12-05T10:00:00Z', [
      { case_id: 'TC-ORDER-001', status: 'failed' },
    ]),
    executionRun('RUN-002', '2026-12-05T11:00:00Z', [
      { case_id: 'TC-ORDER-001', status: 'passed' },
    ]),
  ]);

  const result = verifyKeyword({
    runDir,
    keywordId: CREATE_ID,
    withExecution: true,
  });

  assert.equal(result.results[0].status, 'verified');
  assert.equal(result.results[0].promoted_to_verified, true);
  assert.deepEqual(result.results[0].execution_evidence, [
    'RUN-002/TC-ORDER-001',
  ]);
  assert.deepEqual(result.results[0].errors, []);

  const entry = entryOf(await readIr(keywordIrPath), CREATE_ID);
  assert.equal(entry['status'], 'verified');
  assert.equal(entry['implementation_hash'], sha256File(targetPath));
});

test('with execution keeps implemented when the execution report is missing', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));

  const result = verifyKeyword({
    runDir,
    keywordId: CREATE_ID,
    withExecution: true,
  });

  assert.equal(result.results[0].status, 'implemented');
  assert.equal(result.results[0].promoted_to_verified, false);
  assert.deepEqual(result.results[0].execution_evidence, []);
  assert.ok(
    result.results[0].errors.includes('execution_evidence_missing'),
  );
  const entry = entryOf(await readIr(keywordIrPath), CREATE_ID);
  assert.equal(entry['status'], 'implemented');
});

test('with execution keeps implemented when referenced cases did not pass', async (t) => {
  for (const status of ['failed', 'skipped', 'blocked', 'error']) {
    const { runDir, keywordsRoot } = await makeRun(t);
    await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));
    await writeExecutionReport(runDir, [
      executionRun('RUN-003', '2026-12-05T12:00:00Z', [
        { case_id: 'TC-ORDER-001', status },
      ]),
    ]);

    const result = verifyKeyword({
      runDir,
      keywordId: CREATE_ID,
      withExecution: true,
    });

    assert.equal(result.results[0].status, 'implemented', status);
    assert.equal(result.results[0].promoted_to_verified, false, status);
    assert.ok(
      result.results[0].errors.some((error) =>
        error.startsWith('execution_not_passed'),
      ),
      status,
    );
  }
});

test('with execution reports execution_result_missing when a case has no result', async (t) => {
  const { runDir, keywordsRoot } = await makeRun(t);
  await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));
  await writeExecutionReport(runDir, [
    executionRun('RUN-004', '2026-12-05T12:30:00Z', []),
  ]);

  const result = verifyKeyword({
    runDir,
    keywordId: CREATE_ID,
    withExecution: true,
  });

  assert.equal(result.results[0].status, 'implemented');
  assert.ok(
    result.results[0].errors.includes(
      'execution_result_missing: TC-ORDER-001',
    ),
  );
});

test('with execution keeps implemented when the keyword has no case_ids', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));
  const ir = await readIr(keywordIrPath);
  entryOf(ir, CREATE_ID)['case_ids'] = [];
  await writeIr(keywordIrPath, ir);
  await writeExecutionReport(runDir, [
    executionRun('RUN-005', '2026-12-05T13:00:00Z', [
      { case_id: 'TC-ORDER-001', status: 'passed' },
    ]),
  ]);

  const result = verifyKeyword({
    runDir,
    keywordId: CREATE_ID,
    withExecution: true,
  });

  assert.equal(result.results[0].status, 'implemented');
  assert.equal(result.results[0].promoted_to_verified, false);
  assert.ok(result.results[0].errors.includes('no_case_evidence'));
});

test('with execution keeps implemented when a referenced case is flaky', async (t) => {
  const { runDir, keywordsRoot } = await makeRun(t);
  await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));
  await writeExecutionReport(runDir, [
    executionRun('RUN-006', '2026-12-05T14:00:00Z', [
      { case_id: 'TC-ORDER-001', status: 'passed' },
    ]),
  ]);
  await writeFlakeReport(runDir, [
    { case_id: 'TC-ORDER-001', flaky: true },
  ]);

  const result = verifyKeyword({
    runDir,
    keywordId: CREATE_ID,
    withExecution: true,
  });

  assert.equal(result.results[0].status, 'implemented');
  assert.equal(result.results[0].promoted_to_verified, false);
  assert.deepEqual(result.results[0].execution_evidence, [
    'RUN-006/TC-ORDER-001',
  ]);
  assert.ok(
    result.results[0].errors.includes('execution_flaky: TC-ORDER-001'),
  );
});

test('withExecution: false keeps the structural implemented status', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));
  await writeExecutionReport(runDir, [
    executionRun('RUN-007', '2026-12-05T14:30:00Z', [
      { case_id: 'TC-ORDER-001', status: 'passed' },
    ]),
  ]);

  const result = verifyKeyword({ runDir, keywordId: CREATE_ID });

  assert.equal(result.results[0].status, 'implemented');
  assert.equal('promoted_to_verified' in result.results[0], false);
  assert.equal('execution_evidence' in result.results[0], false);
  const entry = entryOf(await readIr(keywordIrPath), CREATE_ID);
  assert.equal(entry['status'], 'implemented');
});

test('with execution and apply: false writes no keyword-ir changes', async (t) => {
  const { runDir, keywordsRoot, keywordIrPath } = await makeRun(t);
  await placeFixture('impl/create.py', join(keywordsRoot, CREATE_PATH));
  await writeExecutionReport(runDir, [
    executionRun('RUN-008', '2026-12-05T15:00:00Z', [
      { case_id: 'TC-ORDER-001', status: 'passed' },
    ]),
  ]);
  const before = await readFile(keywordIrPath, 'utf8');

  const result = verifyKeyword({
    runDir,
    keywordId: CREATE_ID,
    withExecution: true,
    apply: false,
  });

  assert.equal(result.results[0].status, 'verified');
  assert.equal(await readFile(keywordIrPath, 'utf8'), before);
  const entry = entryOf(await readIr(keywordIrPath), CREATE_ID);
  assert.equal(entry['status'], 'missing');
});
