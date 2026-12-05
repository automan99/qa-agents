import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

interface ParameterSpec {
  type?: string;
  required?: boolean;
  description?: string;
}

interface ToolSpec {
  name: string;
  parameters: Record<string, ParameterSpec>;
}

const NEW_TOOLS = [
  'atd_plan_workflow',
  'atd_import_cases',
  'atd_export_cases',
];

function toolSpecs(): ToolSpec[] {
  const script =
    "import('./lib/tools.js').then(m => " +
    'console.log(JSON.stringify(m.TOOL_SPECS.map(t => ' +
    '({name: t.name, parameters: t.parameters})))))';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoPath('packaging', 'dsh'),
  });
  assert.equal(result.status, 0, String(result.stderr));
  return JSON.parse(String(result.stdout)) as ToolSpec[];
}

function buildArgs(
  name: string,
  args: Record<string, unknown>,
): string[] {
  const script =
    "import('./lib/tools.js').then(m => {" +
    `const spec = m.TOOL_SPECS.find((t) => t.name === ${JSON.stringify(name)});` +
    `console.log(JSON.stringify(spec.buildArgs(${JSON.stringify(args)})))` +
    '})';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoPath('packaging', 'dsh'),
  });
  assert.equal(result.status, 0, String(result.stderr));
  return JSON.parse(String(result.stdout)) as string[];
}

function command(name: string): string {
  return readFileSync(
    repoPath('packaging', 'claude-code', 'commands', name),
    'utf8',
  );
}

test('DSH registry exposes unified entry and case tools', () => {
  const specs = toolSpecs();
  const byName = new Map(specs.map((spec) => [spec.name, spec]));

  for (const name of NEW_TOOLS) {
    assert.ok(byName.has(name), name);
  }

  assert.equal(byName.get('atd_plan_workflow')?.parameters['project']?.required, true);
  for (const name of ['source', 'run_dir', 'project']) {
    assert.equal(
      byName.get('atd_import_cases')?.parameters[name]?.required,
      true,
      name,
    );
  }
  for (const name of ['ir', 'out']) {
    assert.equal(
      byName.get('atd_export_cases')?.parameters[name]?.required,
      true,
      name,
    );
  }
});

test('new tools build the expected CLI argv', () => {
  assert.deepEqual(
    buildArgs('atd_plan_workflow', { project: 'P1' }),
    ['plan-workflow', '--project', 'P1', '--json'],
  );
  assert.deepEqual(
    buildArgs('atd_plan_workflow', {
      project: 'P1',
      docs: '/docs/a.md\n/docs/b.md\n',
      root: '.atd',
      baseline_dir: '.atd/projects/P1/baselines/BL-1',
      existing_run: '.atd/projects/P1/runs/RUN-1',
      automation: 'full',
      intent: 'design',
      out: 'plan.json',
    }),
    [
      'plan-workflow',
      '--project',
      'P1',
      '--doc',
      '/docs/a.md',
      '--doc',
      '/docs/b.md',
      '--root',
      '.atd',
      '--baseline-dir',
      '.atd/projects/P1/baselines/BL-1',
      '--existing-run',
      '.atd/projects/P1/runs/RUN-1',
      '--automation',
      'full',
      '--intent',
      'design',
      '--out',
      'plan.json',
      '--json',
    ],
  );

  assert.deepEqual(
    buildArgs('atd_import_cases', {
      source: 'cases/order',
      run_dir: '.atd/projects/P1/runs/RUN-1',
      project: 'P1',
    }),
    [
      'import-cases',
      '--source',
      'cases/order',
      '--run-dir',
      '.atd/projects/P1/runs/RUN-1',
      '--project',
      'P1',
      '--json',
    ],
  );
  assert.deepEqual(
    buildArgs('atd_import_cases', {
      source: 'cases/order',
      run_dir: 'run',
      project: 'P1',
      task: 'TASK-1',
      dry_run: true,
    }),
    [
      'import-cases',
      '--source',
      'cases/order',
      '--run-dir',
      'run',
      '--project',
      'P1',
      '--task',
      'TASK-1',
      '--dry-run',
      '--json',
    ],
  );
  assert.deepEqual(
    buildArgs('atd_import_cases', {
      source: 'cases/order',
      run_dir: 'run',
      project: 'P1',
      json: false,
    }),
    [
      'import-cases',
      '--source',
      'cases/order',
      '--run-dir',
      'run',
      '--project',
      'P1',
    ],
  );

  assert.deepEqual(
    buildArgs('atd_export_cases', {
      ir: 'run/artifacts/test-case-ir.json',
      out: 'cases/order-export',
    }),
    [
      'export-cases',
      '--ir',
      'run/artifacts/test-case-ir.json',
      '--out',
      'cases/order-export',
    ],
  );
});

test('run command documents the unified entry', () => {
  const text = command('run.md');
  for (const needle of [
    'plan-workflow',
    '--project',
    '--automation',
    '--intent',
    'confirmation.required',
    'init-run',
    'import-cases',
    '/atd-test-design:design',
    '/atd-test-design:change',
  ]) {
    assert.ok(text.includes(needle), needle);
  }
  assert.ok(text.includes('不得在“新建首次设计”和“变更现有基线”之间静默选择'));
  assert.ok(text.includes('绕过子 DAG 的门禁'));
});

test('cases command documents import and export without dual sources', () => {
  const text = command('cases.md');
  for (const needle of [
    '/atd-test-design:cases import',
    '/atd-test-design:cases export',
    'import-cases',
    'export-cases',
    'test-case-ir.json',
    'import-report-ir.json',
    'case-set-manifest',
    'E_DUAL_SOURCE',
    'legacy-yaml',
    'publish_eligible: false',
    'map-legacy-cases',
  ]) {
    assert.ok(text.includes(needle), needle);
  }
  // 导出示例不得承诺顶层 test_type：ATD 的 test_type 映射为 case_type。
  assert.equal(
    /^\s*test_type\s*:/m.test(text),
    false,
    'cases.md must not show a top-level test_type field',
  );
});
