import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { loadJson, writeJsonAtomic } from '../common.js';
import { repoPath, runCli, tempDir } from './helpers.js';

type Dict = Record<string, any>;
type TestCtx = { after: (fn: () => void | Promise<void>) => void };

async function initRunFixture(
  t: TestCtx,
  options: { automation?: string; scope?: string; assuranceScope?: string } = {},
): Promise<{ root: string; runDir: string; doc: string }> {
  const dir = await tempDir(t);
  const root = join(dir.path, '.atd');
  const doc = join(dir.path, 'prd.md');
  await writeFile(doc, '# 需求\n\n提交订单。\n', 'utf8');
  const args = [
    'init-run',
    '--root',
    root,
    '--project',
    'P1',
    '--run-id',
    'RUN-ENTRY',
    '--doc',
    doc,
  ];
  if (options.automation !== undefined) {
    args.push('--automation', options.automation);
  }
  if (options.scope !== undefined) {
    args.push('--automation-scope', options.scope);
  }
  if (options.assuranceScope !== undefined) {
    args.push('--assurance-scope', options.assuranceScope);
  }
  const result = await runCli(args);
  assert.equal(result.status, 0, result.stderr);
  return { root, runDir: result.stdout.trim(), doc };
}

/** 构造一个“自动化 step 正在运行”的既有 run，供 Run Router resume。 */
async function plannedRunFixture(
  t: TestCtx,
): Promise<{ root: string; runDir: string; doc: string }> {
  const { root, runDir, doc } = await initRunFixture(t);
  const run = loadJson(join(runDir, 'run.json')) as Dict;
  run['workflow_plan'] = {
    current_step: 'S2',
    steps: [
      {
        step_id: 'S1',
        kind: 'first-design',
        dag: 'first-design',
        enabled: true,
        reason: 'initial design',
        status: 'completed',
      },
      {
        step_id: 'S2',
        kind: 'automation',
        dag: 'automation',
        enabled: true,
        reason: 'automation=full',
        status: 'running',
      },
    ],
  };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return { root, runDir, doc };
}

test('init-run without automation writes no capability profile', async (t) => {
  const { runDir } = await initRunFixture(t, { automation: undefined });
  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal('capability_profile' in run, false);
});

test('init-run --automation off writes no capability profile', async (t) => {
  const { runDir } = await initRunFixture(t, { automation: 'off' });
  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal('capability_profile' in run, false);
});

test('init-run --automation full writes an enabled full profile', async (t) => {
  const { runDir } = await initRunFixture(t, { automation: 'full' });
  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal(run['capability_profile']['automation']['enabled'], true);
  assert.equal(run['capability_profile']['automation']['scope'], 'full');
  assert.equal(run['capability_profile']['automation']['profile_source'], 'init-run');
});

test('init-run --automation auto writes an enabled profile with the chosen scope', async (t) => {
  const { runDir } = await initRunFixture(t, {
    automation: 'auto',
    scope: 'incremental',
  });
  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal(run['capability_profile']['automation']['enabled'], true);
  assert.equal(run['capability_profile']['automation']['scope'], 'incremental');
});

test('init-run writes assurance_scope and defaults to assurance', async (t) => {
  const { runDir } = await initRunFixture(t, { automation: 'full' });
  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal(run['assurance_scope'], 'assurance');
});

test('init-run --assurance-scope contract writes the contract scope', async (t) => {
  const { runDir } = await initRunFixture(t, {
    automation: 'full',
    assuranceScope: 'contract',
  });
  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal(run['assurance_scope'], 'contract');
});

test('set-assurance-scope rejects an assurance to contract downgrade without force', async (t) => {
  const { runDir } = await initRunFixture(t, { automation: 'full' });
  assert.equal(
    (loadJson(join(runDir, 'run.json')) as Dict)['assurance_scope'],
    'assurance',
  );

  const result = await runCli([
    'set-assurance-scope',
    '--run-dir',
    runDir,
    '--scope',
    'contract',
    '--json',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /force/);
  assert.equal(
    (loadJson(join(runDir, 'run.json')) as Dict)['assurance_scope'],
    'assurance',
  );
});

test('set-assurance-scope --force downgrades and records a decision', async (t) => {
  const { runDir } = await initRunFixture(t, { automation: 'full' });

  const result = await runCli([
    'set-assurance-scope',
    '--run-dir',
    runDir,
    '--scope',
    'contract',
    '--force',
    '--reason',
    'explicit fixture downgrade',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    (JSON.parse(result.stdout) as Dict)['assurance_scope'],
    'contract',
  );
  assert.equal(
    (loadJson(join(runDir, 'run.json')) as Dict)['assurance_scope'],
    'contract',
  );
  const decisions = readdirSync(join(runDir, 'decisions')).filter((name) =>
    name.endsWith('.json'),
  );
  assert.ok(decisions.length > 0, 'forced downgrade must record a decision');
});

test('set-assurance-scope allows contract to assurance', async (t) => {
  const { runDir } = await initRunFixture(t, {
    automation: 'full',
    assuranceScope: 'contract',
  });
  const result = await runCli([
    'set-assurance-scope',
    '--run-dir',
    runDir,
    '--scope',
    'assurance',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    (loadJson(join(runDir, 'run.json')) as Dict)['assurance_scope'],
    'assurance',
  );
});

test('DSH atd_init_run forwards automation and automation scope', () => {
  const source = readFileSync(repoPath('packaging', 'dsh', 'lib', 'tools.js'), 'utf8');
  const start = source.indexOf("name: 'atd_init_run'");
  assert.ok(start >= 0, 'atd_init_run spec must exist');
  const next = source.indexOf("name: '", start + 10);
  const block = source.slice(start, next > start ? next : undefined);
  assert.ok(block.includes('automation:'), 'automation parameter');
  assert.ok(block.includes('automation_scope'), 'automation_scope parameter');
  assert.ok(block.includes('assurance_scope'), 'assurance_scope parameter');
  assert.ok(
    block.includes("pushOptional(argv, '--automation'"),
    '--automation argv',
  );
  assert.ok(
    block.includes("pushOptional(argv, '--automation-scope'"),
    '--automation-scope argv',
  );
  assert.ok(
    block.includes("pushOptional(argv, '--assurance-scope'"),
    '--assurance-scope argv',
  );
});

test('plan-workflow writes an enabled profile before the automation step', async (t) => {
  const { root, runDir } = await plannedRunFixture(t);

  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--root',
    root,
    '--automation',
    'full',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout) as Dict;
  assert.deepEqual(
    (plan['steps'] as Dict[]).map((step) => step['kind']),
    ['first-design', 'automation'],
  );

  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal(run['capability_profile']['automation']['enabled'], true);
  assert.equal(run['capability_profile']['automation']['scope'], 'full');
  assert.equal(
    run['capability_profile']['automation']['profile_source'],
    'plan-workflow',
  );
});

test('plan-workflow does not override an explicit off decision', async (t) => {
  const { root, runDir } = await plannedRunFixture(t);

  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--root',
    root,
    '--automation',
    'off',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);

  const run = loadJson(join(runDir, 'run.json')) as Dict;
  assert.equal('capability_profile' in run, false);
});

test('plan-workflow keeps an existing disabled profile (explicit user decision)', async (t) => {
  const { root, runDir } = await plannedRunFixture(t);
  const disable = await runCli([
    'set-automation-profile',
    '--run-dir',
    runDir,
    '--enabled',
    'false',
    '--execution-adapter',
    'lingce-pytest',
  ]);
  assert.equal(disable.status, 0, disable.stderr);
  const before = (loadJson(join(runDir, 'run.json')) as Dict)[
    'capability_profile'
  ]['automation'];

  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--root',
    root,
    '--automation',
    'full',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);

  // ensureAutomationProfile 在 runLock 内原子读-判-写：显式 disabled 决策
  // 必须逐字段保留，不能被 plan-workflow 的 enabled 写入覆盖。
  const after = (loadJson(join(runDir, 'run.json')) as Dict)[
    'capability_profile'
  ]['automation'];
  assert.deepEqual(after, before);
  assert.equal(after['enabled'], false);
  assert.equal(after['scope'], 'off');
  assert.equal(after['execution_adapter'], 'lingce-pytest');
});

test('plan-workflow keeps an existing incremental profile without downgrading it', async (t) => {
  const { root, runDir } = await plannedRunFixture(t);
  const enable = await runCli([
    'set-automation-profile',
    '--run-dir',
    runDir,
    '--enabled',
    'true',
    '--scope',
    'incremental',
  ]);
  assert.equal(enable.status, 0, enable.stderr);
  const before = (loadJson(join(runDir, 'run.json')) as Dict)[
    'capability_profile'
  ]['automation'];

  const result = await runCli([
    'plan-workflow',
    '--project',
    'P1',
    '--root',
    root,
    '--automation',
    'full',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);

  // 并发/既有 incremental scope 不被 plan-workflow 的 full 决策覆盖。
  const profile = (loadJson(join(runDir, 'run.json')) as Dict)[
    'capability_profile'
  ]['automation'];
  assert.deepEqual(profile, before);
  assert.equal(profile['enabled'], true);
  assert.equal(profile['scope'], 'incremental');
});
