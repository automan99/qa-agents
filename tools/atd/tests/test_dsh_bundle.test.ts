import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { loadVersions } from '../versions.js';
import { repoPath, runScript } from './helpers.js';

let tempRoot = '';
let bundle = '';

before(async () => {
  tempRoot = mkdtempSync(join(tmpdir(), 'atd-dsh-'));
  const out = join(tempRoot, 'dist');
  const result = await runScript('build.mjs', ['--target', 'dsh', '--out', out]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  bundle = join(out, 'dsh');
});

after(() => {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
});

test('bundle manifest and payload', () => {
  const packageJson = JSON.parse(
    readFileSync(join(bundle, 'package.json'), 'utf8'),
  );
  assert.equal(packageJson['dsh']['bundle']['patch'], './cordis.patch.yml');
  assert.equal(packageJson['version'], loadVersions()['adapter_dsh']);
  assert.ok(packageJson['engines']['dsh'].includes('0.2.2-rc.5'));
  assert.ok(packageJson['engines']['node'].includes('24.9.0'));
  const patch = parseYaml(
    readFileSync(join(bundle, 'cordis.patch.yml'), 'utf8'),
  );
  const inserted = patch[0]['insert'];
  assert.equal(inserted[0]['id'], 'atd-test-design');
  assert.equal(inserted[0]['name'], 'dsh-atd-test-design');
  assert.equal(inserted[1]['id'], 'atd-workflows');

  for (const relative of [
    'index.js',
    'workflow-tool.js',
    'lib/tools.js',
    'lib/cli.js',
    'lib/console.js',
    'lib/skills.js',
    'lib/workflow.js',
    'lib/dispatch.js',
    'lib/hooks.js',
    'lib/capabilities.js',
    'methods/catalog.json',
    'skills/atd-pipeline/SKILL.md',
    'methods/functional/boundary-value/METHOD.md',
    'tools/atd/cli.js',
    'runtime/prompts/requirement-analyzer.md',
    'workflows/design-seg1.workflow.js',
    'workflows/design-seg2.workflow.js',
    'workflows/design-seg3.workflow.js',
    'workflows/design-seg4.workflow.js',
    'workflows/design-seg5.workflow.js',
    'workflows/change-seg1.workflow.js',
    'workflows/change-seg2.workflow.js',
    'workflows/change-seg3.workflow.js',
    'workflows/design.workflow.js',
    'workflows/change.workflow.js',
    'workflows/worker.workflow.js',
    'workflows/first-design.candidate.yaml',
    'workflows/change.candidate.yaml',
  ]) {
    assert.ok(existsSync(join(bundle, relative)), relative);
  }
  // Node 运行时不再打包 Python requirements。
  assert.ok(!existsSync(join(bundle, 'requirements.txt')));
  const workflowTool = readFileSync(
    join(bundle, 'workflow-tool.js'),
    'utf8',
  );
  assert.ok(workflowTool.includes('atd_run_design_workflow'));
  assert.ok(workflowTool.includes('atd_run_change_workflow'));
  assert.ok(workflowTool.includes('atd_resume_design_workflow'));
  assert.ok(workflowTool.includes('atd_resume_change_workflow'));

  // 打包后的 DSH 适配层必须启动 Node CLI，而不是 Python。
  const cli = readFileSync(join(bundle, 'lib', 'cli.js'), 'utf8');
  assert.ok(cli.includes("'tools', 'atd', 'cli.js'"));
  assert.ok(cli.includes('process.execPath'));
  assert.ok(!cli.includes('DSH_ATD_PYTHON'));
  assert.ok(!cli.includes('cli.py'));
});

test('javascript syntax', () => {
  for (const relative of [
    'index.js',
    'workflow-tool.js',
    'lib/tools.js',
    'lib/cli.js',
    'lib/console.js',
    'lib/skills.js',
    'lib/workflow.js',
    'lib/dispatch.js',
    'lib/hooks.js',
    'lib/capabilities.js',
  ]) {
    const result = spawnSync(process.execPath, [
      '--check',
      join(bundle, relative),
    ]);
    assert.equal(
      result.status,
      0,
      `${relative}: ${String(result.stderr)}`,
    );
  }
  const workflow = readFileSync(
    join(bundle, 'workflows', 'design.workflow.js'),
    'utf8',
  );
  assert.ok(workflow.includes("phase('A1 需求分析')"));
  assert.ok(workflow.includes("return { status: 'completed'"));
  assert.ok(workflow.includes('atd_update_phase --phase A1 --status running'));
  assert.ok(workflow.includes('atd_update_phase --phase A6 --status running'));
  assert.ok(workflow.includes('atd_update_module --phase A6'));
  const changeWorkflow = readFileSync(
    join(bundle, 'workflows', 'change.workflow.js'),
    'utf8',
  );
  assert.ok(changeWorkflow.includes("phase('C1 文档差异')"));
  assert.ok(
    changeWorkflow.includes('atd_update_phase --phase C5 --status running'),
  );
  assert.ok(
    changeWorkflow.includes('atd_update_phase --phase C1 --status passed'),
  );
  assert.ok(
    changeWorkflow.includes('atd_update_phase --phase C3 --status passed'),
  );
  assert.ok(
    changeWorkflow.includes('atd_update_phase --phase C4 --status passed'),
  );
  assert.ok(changeWorkflow.includes('atd_update_module --phase C5'));
  const designSeg1 = readFileSync(
    join(bundle, 'workflows', 'design-seg1.workflow.js'),
    'utf8',
  );
  assert.ok(designSeg1.includes("phase('A1 需求分析')"));
  assert.ok(designSeg1.includes('open-review --stage requirement --phase A1'));
  const designSeg4 = readFileSync(
    join(bundle, 'workflows', 'design-seg4.workflow.js'),
    'utf8',
  );
  assert.ok(designSeg4.includes('stop_before_a8'));
  const changeSeg2 = readFileSync(
    join(bundle, 'workflows', 'change-seg2.workflow.js'),
    'utf8',
  );
  assert.ok(changeSeg2.includes('open-review --stage cases --phase C6'));
  assert.ok(!changeSeg2.includes('--stage test_points'));
  const parser =
    "const fs=require('node:fs');" +
    'const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;' +
    'for (const file of process.argv.slice(1)) {' +
    "new AsyncFunction('args','agent','parallel','phase','log'," +
    "fs.readFileSync(file,'utf8'));}" +
    "console.log('workflow-ok')";
  const segmentFiles = [];
  for (let index = 1; index <= 5; index += 1) {
    segmentFiles.push(join(bundle, 'workflows', `design-seg${index}.workflow.js`));
  }
  for (let index = 1; index <= 3; index += 1) {
    segmentFiles.push(join(bundle, 'workflows', `change-seg${index}.workflow.js`));
  }
  const result = spawnSync(process.execPath, [
    '-e',
    parser,
    join(bundle, 'workflows', 'design.workflow.js'),
    join(bundle, 'workflows', 'change.workflow.js'),
    join(bundle, 'workflows', 'worker.workflow.js'),
    ...segmentFiles,
  ]);
  assert.equal(result.status, 0, String(result.stderr));
  assert.ok(String(result.stdout).includes('workflow-ok'));
});

test('tool specs are importable', () => {
  const script =
    "import('./lib/tools.js').then(m => {" +
    "const spec=m.TOOL_SPECS.find(t=>t.name==='atd_update_phase');" +
    "const args=spec.buildArgs({run_dir:'r',phase:'A1',status:'running'," +
    "agent:'requirement-analyzer'});" +
    "console.log(JSON.stringify({names:m.TOOL_SPECS.map(t=>t.name),args}))" +
    '})';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: bundle,
  });
  assert.equal(result.status, 0, String(result.stderr));
  const payload = JSON.parse(String(result.stdout));
  const names: string[] = payload['names'];
  assert.ok(payload['args'].includes('--agent'));
  assert.ok(payload['args'].includes('requirement-analyzer'));
  assert.ok(names.length >= 15);
  for (const name of [
    'atd_init_run',
    'atd_check_gate',
    'atd_change_plan',
    'atd_change_set_from_run',
    'atd_derive_obligations',
    'atd_check_coverage',
    'atd_review_obligations',
    'atd_sanitize_review_input',
    'atd_emit_event',
    'atd_update_module',
    'atd_run_status',
    'atd_run_card',
    'atd_console',
  ]) {
    assert.ok(names.includes(name), name);
  }
});

test('skill registration covers all methods', () => {
  const catalog = JSON.parse(
    readFileSync(join(bundle, 'methods', 'catalog.json'), 'utf8'),
  );
  const script =
    "import('./lib/skills.js').then(m => {" +
    'const skills=[];' +
    'm.registerSkills({skills:{register:(s)=>skills.push(s)}});' +
    'console.log(JSON.stringify(skills))' +
    '})';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: bundle,
  });
  assert.equal(result.status, 0, String(result.stderr));
  const skillsArray: Array<{ name: string; content: string }> = JSON.parse(
    String(result.stdout),
  );
  const skills = new Map(skillsArray.map((skill) => [skill.name, skill]));
  for (const method of catalog['methods']) {
    assert.ok(skills.has(method['id']), method['id']);
  }
  // 非 functional 分组也必须从 METHOD.md 读取，而不是 catalog 兜底文案。
  assert.ok(skills.get('pairwise')?.content.includes('## 指导'));
  assert.ok(skills.get('boundary-value')?.content.includes('## 何时使用'));
});

test('hooks guard paths', () => {
  const allowed = join(tempRoot, 'allowed');
  mkdirSync(allowed, { recursive: true });
  const script =
    "import('./lib/hooks.js').then(m => {" +
    'const roots=[process.env.ALLOWED];' +
    "const inside=m.evaluateToolInput('Bash'," +
    "{command:'atd plan --run-dir '+process.env.ALLOWED+'/run'},roots);" +
    "const outside=m.evaluateToolInput('Bash'," +
    "{command:'atd plan --run-dir /tmp/atd-elsewhere/run'},roots);" +
    'console.log(JSON.stringify({inside,outside}))' +
    '})';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: bundle,
    env: { ...process.env, ALLOWED: allowed },
  });
  assert.equal(result.status, 0, String(result.stderr));
  const decisions = JSON.parse(String(result.stdout));
  assert.equal(decisions['inside']['decision'], 'allow');
  assert.equal(decisions['outside']['decision'], 'deny');
});

test('missing required capabilities fail closed', () => {
  const script =
    "import('./lib/capabilities.js').then(m => {" +
    'const missing=m.missingCapabilities({});' +
    'let threw=false;' +
    'try { m.assertCapabilities({}); } catch (e) { threw=true }' +
    'const ok=m.assertCapabilities({tools:{register(){}},' +
    'skills:{register(){}}});' +
    'console.log(JSON.stringify({missing,threw,ok}))' +
    '})';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: bundle,
  });
  assert.equal(result.status, 0, String(result.stderr));
  const payload = JSON.parse(String(result.stdout));
  assert.deepEqual(payload['missing'], ['tools', 'skills']);
  assert.ok(payload['threw']);
  assert.ok(payload['ok']);
});

test('apply smoke script parses', () => {
  const result = spawnSync(process.execPath, [
    '--check',
    repoPath('evaluation', 'dsh_apply_smoke.mjs'),
  ]);
  assert.equal(result.status, 0, String(result.stderr));
});
