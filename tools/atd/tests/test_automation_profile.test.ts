import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  automationGateFor,
  ensureAutomationProfile,
  readAutomationProfile,
  writeAutomationProfile,
} from '../automation_profile.js';
import { ValueError } from '../common.js';
import { initRun } from '../init_run.js';
import { migrate_run } from '../migrate.js';
import { readJson, runCli, tempDir } from './helpers.js';

type Dict = Record<string, any>;

function writeDoc(dir: string): string {
  const doc = join(dir, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return doc;
}

test('initRun writes full/incremental automation profiles', async (t) => {
  const dir = await tempDir(t);
  const doc = writeDoc(dir.path);
  const full = initRun(dir.path, 'P1', 'RUN-FULL', [doc], 'first-design', {
    automation: { enabled: true, scope: 'full' },
  });
  const fullRun = (await readJson(join(full, 'run.json'))) as Dict;
  assert.deepEqual(fullRun['capability_profile']['automation'], {
    enabled: true,
    scope: 'full',
    scenes: ['common'],
    execution_adapter: 'pytest-local',
    profile_source: 'init-run',
  });
  const inc = initRun(dir.path, 'P1', 'RUN-INC', [doc], 'first-design', {
    automation: { enabled: true, scope: 'incremental' },
  });
  const incRun = (await readJson(join(inc, 'run.json'))) as Dict;
  assert.equal(automationGateFor(readAutomationProfile(incRun), 'approval'), 'E-C-G4');
  assert.equal(automationGateFor(readAutomationProfile(incRun), 'publish'), 'E-C-G5');
});

test('initRun without automation keeps legacy run shape', async (t) => {
  const dir = await tempDir(t);
  const doc = writeDoc(dir.path);
  const runDir = initRun(dir.path, 'P1', 'RUN-LEGACY', [doc]);
  const run = (await readJson(join(runDir, 'run.json'))) as Dict;
  assert.equal(run['capability_profile'], undefined);
  assert.equal(readAutomationProfile(run), null);
  assert.equal(automationGateFor(null, 'approval'), null);
});

test('ensure is idempotent and does not overwrite an existing profile', async (t) => {
  const dir = await tempDir(t);
  const doc = writeDoc(dir.path);
  const runDir = initRun(dir.path, 'P1', 'RUN-1', [doc]);

  const first = ensureAutomationProfile(runDir, {
    enabled: true,
    scope: 'full',
  });
  assert.deepEqual(first, {
    enabled: true,
    scope: 'full',
    scenes: ['common'],
    execution_adapter: 'pytest-local',
    profile_source: 'derived',
  });

  const second = ensureAutomationProfile(runDir, {
    enabled: false,
    scope: 'incremental',
  });
  assert.deepEqual(second, first);
  const run = (await readJson(join(runDir, 'run.json'))) as Dict;
  assert.deepEqual(run['capability_profile']['automation'], first);
  assert.equal(automationGateFor(second, 'approval'), 'E-G4');
  assert.equal(automationGateFor(second, 'publish'), 'E-G5');
});

test('writeAutomationProfile preserves unrelated capability_profile keys', async (t) => {
  const dir = await tempDir(t);
  const doc = writeDoc(dir.path);
  const runDir = initRun(dir.path, 'P1', 'RUN-1', [doc]);

  const runPath = join(runDir, 'run.json');
  const run = (await readJson(runPath)) as Dict;
  run['capability_profile'] = { other: { kept: true } };
  writeFileSync(runPath, JSON.stringify(run), 'utf8');

  writeAutomationProfile(runDir, {
    enabled: true,
    scope: 'incremental',
    scenes: ['common', 'orders'],
    execution_adapter: 'pytest-local',
    profile_source: 'plan-workflow',
  });

  const updated = (await readJson(runPath)) as Dict;
  assert.deepEqual(updated['capability_profile']['other'], { kept: true });
  assert.deepEqual(updated['capability_profile']['automation'], {
    enabled: true,
    scope: 'incremental',
    scenes: ['common', 'orders'],
    execution_adapter: 'pytest-local',
    profile_source: 'plan-workflow',
  });
});

test('invalid scope fails closed', async (t) => {
  const dir = await tempDir(t);
  const doc = writeDoc(dir.path);
  const runDir = initRun(dir.path, 'P1', 'RUN-1', [doc]);
  assert.throws(
    () =>
      writeAutomationProfile(runDir, {
        enabled: true,
        scope: 'nope' as never,
        scenes: ['common'],
        execution_adapter: 'pytest-local',
        profile_source: 'derived',
      }),
    ValueError,
  );
});

test('disabled or off profiles do not map to gates', () => {
  const base = {
    enabled: true,
    scope: 'full' as const,
    scenes: ['common'],
    execution_adapter: 'pytest-local',
    profile_source: 'init-run' as const,
  };
  assert.equal(automationGateFor({ ...base, enabled: false }, 'approval'), null);
  assert.equal(
    automationGateFor({ ...base, scope: 'off' }, 'publish'),
    null,
  );
});

test('migrate-run --apply backfills derived profile when automation artifacts exist', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'R1',
      project_id: 'P1',
      dag: 'first-design',
      phases: {},
      artifacts: [],
      gates: {},
      created_at: '2026-12-04T00:00:00Z',
    }),
    'utf8',
  );
  writeFileSync(
    join(runDir, 'artifacts', 'automation-design-ir.json'),
    JSON.stringify({
      artifact_id: 'AUTOIR-1',
      artifact_type: 'automation_design_ir',
      status: 'draft',
    }),
    'utf8',
  );

  const result = migrate_run(runDir, true);
  assert.equal(result['status'], 'pass', JSON.stringify(result['errors']));
  const run = (await readJson(join(runDir, 'run.json'))) as Dict;
  assert.deepEqual(run['capability_profile']['automation'], {
    enabled: true,
    scope: 'full',
    scenes: ['common'],
    execution_adapter: 'pytest-local',
    profile_source: 'migrate',
  });
});

test('migrate-run dry-run does not write the profile', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1', artifacts: [], gates: {} }),
    'utf8',
  );
  writeFileSync(
    join(runDir, 'artifacts', 'execution-report-ir.json'),
    JSON.stringify({ artifact_id: 'EXE-1', artifact_type: 'execution_report_ir', status: 'draft' }),
    'utf8',
  );

  migrate_run(runDir, false);
  const run = (await readJson(join(runDir, 'run.json'))) as Dict;
  assert.equal(run['capability_profile'], undefined);
});

test('init-run CLI writes the automation profile from flags', async (t) => {
  const dir = await tempDir(t);
  const doc = writeDoc(dir.path);
  const root = join(dir.path, '.atd');
  const result = await runCli([
    'init-run',
    '--root',
    root,
    '--project',
    'P1',
    '--run-id',
    'RUN-CLI',
    '--doc',
    doc,
    '--automation',
    'full',
    '--automation-scope',
    'incremental',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const run = (await readJson(
    join(root, 'projects', 'P1', 'runs', 'RUN-CLI', 'run.json'),
  )) as Dict;
  assert.equal(run['capability_profile']['automation']['enabled'], true);
  assert.equal(run['capability_profile']['automation']['scope'], 'incremental');
});

test('set-automation-profile CLI writes the profile', async (t) => {
  const dir = await tempDir(t);
  const doc = writeDoc(dir.path);
  const root = join(dir.path, '.atd');
  const runDir = initRun(root, 'P1', 'RUN-SET', [doc]);

  const result = await runCli([
    'set-automation-profile',
    '--run-dir',
    runDir,
    '--enabled',
    'true',
    '--scope',
    'incremental',
    '--scenes',
    'common',
    '--scenes',
    'orders',
    '--execution-adapter',
    'pytest-local',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const run = (await readJson(join(runDir, 'run.json'))) as Dict;
  assert.deepEqual(run['capability_profile']['automation'], {
    enabled: true,
    scope: 'incremental',
    scenes: ['common', 'orders'],
    execution_adapter: 'pytest-local',
    profile_source: 'plan-workflow',
  });
});
