import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath, runCli, tempDir } from './helpers.js';

const REFERENCE_ARTIFACTS = repoPath(
  'evaluation',
  'golden-dataset',
  'automation',
  'reference',
  'AUTO-001',
  'artifacts',
);

/** 最小运行目录：参考产物 + 声明 automation full 能力的 run.json。 */
async function makeRun(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<string> {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await cp(REFERENCE_ARTIFACTS, join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify(
      {
        run_id: 'RUN-RENDER-AUTO',
        project_id: 'PROJ-AUTO-001',
        task_id: 'TASK-AUTO-001',
        dag: 'first-design',
        capability_profile: { automation: { scope: 'full' } },
        phases: {},
        gates: {},
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  return runDir;
}

test('render-doc --kind automation 生成自动化报告', async (t) => {
  const runDir = await makeRun(t);
  const result = await runCli([
    'render-doc',
    '--run-dir',
    runDir,
    '--kind',
    'automation',
  ]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = join(runDir, 'final', 'automation-report.md');
  assert.ok(existsSync(report), result.stdout + result.stderr);
  const content = await readFile(report, 'utf8');
  assert.ok(content.includes('# 自动化测试报告'), content.slice(0, 200));
});

test('render-doc 默认仍生成设计报告', async (t) => {
  const runDir = await makeRun(t);
  const result = await runCli(['render-doc', '--run-dir', runDir]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(join(runDir, 'final', 'test-design-report.md')));
});

test('render-doc --baseline-dir 把基线写入自动化报告', async (t) => {
  const runDir = await makeRun(t);
  const dir = await tempDir(t);
  const baselineDir = join(dir.path, 'baseline');
  await mkdir(baselineDir, { recursive: true });
  await writeFile(
    join(baselineDir, 'automation-baseline-manifest.json'),
    JSON.stringify({ baseline_id: 'BASE-X' }, null, 2) + '\n',
    'utf8',
  );

  const result = await runCli([
    'render-doc',
    '--run-dir',
    runDir,
    '--kind',
    'automation',
    '--baseline-dir',
    baselineDir,
  ]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  const content = await readFile(
    join(runDir, 'final', 'automation-report.md'),
    'utf8',
  );
  assert.ok(content.includes('BASE-X'), content.slice(0, 400));
});

test('render-doc --kind invalid 退出码非零', async (t) => {
  const runDir = await makeRun(t);
  const result = await runCli([
    'render-doc',
    '--run-dir',
    runDir,
    '--kind',
    'invalid',
  ]);
  assert.notEqual(result.status, 0);
});

test('工具契约 atd.render_doc 接受可选 kind 与 baseline_dir', async () => {
  const contract = JSON.parse(
    await readFile(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as { tools: Array<{ name: string; inputs: string[] }> };
  const tool = contract.tools.find((entry) => entry.name === 'atd.render_doc');
  assert.ok(tool, 'atd.render_doc missing');
  assert.ok(tool.inputs.includes('kind?'), tool.inputs.join(','));
  assert.ok(tool.inputs.includes('baseline_dir?'), tool.inputs.join(','));
});

test('DSH 工具 atd_render_doc 传递 kind 与 baseline_dir', async () => {
  const source = await readFile(
    repoPath('packaging', 'dsh', 'lib', 'tools.js'),
    'utf8',
  );
  const start = source.indexOf("name: 'atd_render_doc'");
  assert.ok(start >= 0, 'atd_render_doc missing');
  const block = source.slice(start, start + 600);
  assert.ok(block.includes('args.kind'), block);
  assert.ok(block.includes('args.baseline_dir'), block);
});
