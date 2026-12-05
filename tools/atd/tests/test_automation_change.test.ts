import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { buildAutomationChangeSet } from '../automation_change.js';
import { ValueError } from '../common.js';
import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const FIXTURES = repoPath(
  'tools',
  'atd',
  'tests',
  'fixtures',
  'automation',
  'change',
);
const SCHEMAS = repoPath('schemas');
const SCHEMA_PATH = join(SCHEMAS, 'automation-change-set.schema.json');

type ChangeSet = Record<string, any>;

interface TestContext {
  after: (fn: () => void | Promise<void>) => void;
}

/** 复制一组夹具到临时目录，避免把输出写回仓库。 */
async function copyFixture(t: TestContext, name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `atd-change-${name}-`));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await cp(join(FIXTURES, name, 'artifacts'), join(dir, 'artifacts'), {
    recursive: true,
  });
  return dir;
}

async function buildChange(
  t: TestContext,
): Promise<{ baselineDir: string; runDir: string; changeSet: ChangeSet }> {
  const baselineDir = await copyFixture(t, 'baseline');
  const runDir = await copyFixture(t, 'run');
  const result = buildAutomationChangeSet({ baselineDir, runDir });
  return {
    baselineDir,
    runDir,
    changeSet: result.changeSet as ChangeSet,
  };
}

function caseArrays(changeSet: ChangeSet): Record<string, string[]> {
  return changeSet['cases'] as Record<string, string[]>;
}

function codeSection(changeSet: ChangeSet): {
  affected: string[];
  removed: string[];
  unaffected: Array<Record<string, any>>;
} {
  return changeSet['code'] as {
    affected: string[];
    removed: string[];
    unaffected: Array<Record<string, any>>;
  };
}

function unaffectedEntry(
  changeSet: ChangeSet,
  path: string,
): Record<string, any> | undefined {
  return codeSection(changeSet).unaffected.find((entry) => entry['path'] === path);
}

test('changed case is reported as changed with affected code', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.ok(caseArrays(changeSet)['changed'].includes('TC-1'));
  assert.ok(
    codeSection(changeSet).affected.includes('tests/order/test_tc_1.py'),
  );
});

test('added case is reported as added with affected code', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.ok(caseArrays(changeSet)['added'].includes('TC-2'));
  assert.ok(
    codeSection(changeSet).affected.includes('tests/order/test_tc_2.py'),
  );
});

test('removed case is reported as removed with removed code', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.deepEqual(caseArrays(changeSet)['removed'], ['TC-3']);
  assert.deepEqual(codeSection(changeSet).removed, [
    'tests/order/test_tc_3.py',
  ]);
});

test('unchanged case keeps equal new and baseline code hashes', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.ok(caseArrays(changeSet)['unchanged'].includes('TC-4'));
  const entry = unaffectedEntry(changeSet, 'tests/order/test_tc_4.py');
  assert.ok(entry);
  assert.equal(entry['content_hash'], entry['baseline_content_hash']);
  assert.equal(
    entry['content_hash'],
    'sha256:4444444444444444444444444444444444444444444444444444444444444444',
  );
  assert.ok(
    !codeSection(changeSet).affected.includes('tests/order/test_tc_4.py'),
  );
});

test('unchanged case with drifted code hash warns and moves to affected', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.ok(caseArrays(changeSet)['unchanged'].includes('TC-5'));
  assert.ok(
    (changeSet['warnings'] as string[]).includes(
      'code_changed_without_case_change: tests/order/test_tc_5.py',
    ),
  );
  assert.ok(
    codeSection(changeSet).affected.includes('tests/order/test_tc_5.py'),
  );
  assert.equal(
    unaffectedEntry(changeSet, 'tests/order/test_tc_5.py'),
    undefined,
  );
});

test('unmapped artifact stays unaffected and warns', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.ok(
    (changeSet['warnings'] as string[]).includes('unmapped_artifact: conftest.py'),
  );
  const entry = unaffectedEntry(changeSet, 'conftest.py');
  assert.ok(entry);
  assert.equal(
    entry['content_hash'],
    'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
  );
  assert.equal(
    entry['baseline_content_hash'],
    'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
  );
});

test('changed case without a new code artifact warns', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.ok(caseArrays(changeSet)['changed'].includes('TC-7'));
  assert.ok(
    (changeSet['warnings'] as string[]).includes('missing_code: TC-7'),
  );
  assert.ok(
    !codeSection(changeSet).affected.includes('tests/order/test_tc_7.py'),
  );
});

test('missing baseline artifact throws ValueError with a Chinese message', async (t) => {
  const baselineDir = await copyFixture(t, 'baseline');
  const runDir = await copyFixture(t, 'run');
  await rm(join(baselineDir, 'artifacts', 'automation-plan-ir.json'));

  assert.throws(
    () => buildAutomationChangeSet({ baselineDir, runDir }),
    (error: unknown) =>
      error instanceof ValueError && /缺少基线产物/.test(error.message),
  );
});

test('same inputs produce the same change set and content hash', async (t) => {
  const baselineDir = await copyFixture(t, 'baseline');
  const runDir = await copyFixture(t, 'run');

  const first = buildAutomationChangeSet({ baselineDir, runDir });
  const second = buildAutomationChangeSet({ baselineDir, runDir });

  assert.equal(first.changeSet['content_hash'], second.changeSet['content_hash']);
  const { created_at: _firstCreatedAt, ...firstRest } = first.changeSet;
  const { created_at: _secondCreatedAt, ...secondRest } = second.changeSet;
  assert.deepEqual(firstRest, secondRest);

  assert.ok(existsSync(first.changeSetPath));
  const onDisk = JSON.parse(await readFile(first.changeSetPath, 'utf8'));
  assert.deepEqual(onDisk, second.changeSet);
});

test('change set validates against the automation change set schema', async (t) => {
  const { changeSet } = await buildChange(t);

  assert.deepEqual(validateArtifact(changeSet, SCHEMA_PATH, SCHEMAS), []);
  assert.deepEqual(changeSet['cases'], {
    added: ['TC-2'],
    removed: ['TC-3'],
    changed: ['TC-1', 'TC-7'],
    unchanged: ['TC-4', 'TC-5'],
  });
  assert.deepEqual(changeSet['summary'], {
    added: 1,
    removed: 1,
    changed: 2,
    unchanged: 2,
    affected_code: 3,
    removed_code: 1,
    unaffected_code: 2,
  });
});
