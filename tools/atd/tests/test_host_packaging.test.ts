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

const REVIEW_TOOLS = [
  'atd_open_review',
  'atd_get_review',
  'atd_list_reviews',
  'atd_mark_review_item',
  'atd_unmark_review_item',
  'atd_submit_review',
  'atd_reopen_review',
  'atd_check_review',
  'atd_cancel_review',
  'atd_get_hitl',
  'atd_set_hitl',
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

test('DSH registry exposes review and hitl tools with argv', () => {
  const specs = toolSpecs();
  const names = specs.map((spec) => spec.name);
  for (const name of REVIEW_TOOLS) assert.ok(names.includes(name), name);

  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  for (const name of ['run_dir', 'stage']) {
    assert.equal(byName.get('atd_open_review')?.parameters[name]?.required, true, name);
  }
  for (const name of ['root', 'project']) {
    assert.equal(byName.get('atd_set_hitl')?.parameters[name]?.required, true, name);
  }
  for (const name of ['run_dir', 'id', 'item', 'note']) {
    assert.equal(
      byName.get('atd_mark_review_item')?.parameters[name]?.required,
      true,
      name,
    );
  }

  assert.deepEqual(
    buildArgs('atd_open_review', { run_dir: 'r', stage: 'cases' }),
    ['open-review', '--run-dir', 'r', '--stage', 'cases', '--json'],
  );
  assert.deepEqual(
    buildArgs('atd_mark_review_item', {
      run_dir: 'r',
      id: 'REV-1',
      item: 'TC-001',
      note: '补充边界用例',
      suggestion: '加一条空值用例',
      by: 'human',
    }),
    [
      'mark-review-item',
      '--run-dir',
      'r',
      '--id',
      'REV-1',
      '--item',
      'TC-001',
      '--note',
      '补充边界用例',
      '--suggestion',
      '加一条空值用例',
      '--by',
      'human',
      '--json',
    ],
  );
  assert.deepEqual(
    buildArgs('atd_check_review', { run_dir: 'r', stage: 'test_points' }),
    ['check-review', '--run-dir', 'r', '--stage', 'test_points', '--json'],
  );
  assert.deepEqual(
    buildArgs('atd_set_hitl', {
      root: '.atd',
      project: 'P1',
      enable: 'requirement,cases',
      disable: 'strategy',
    }),
    [
      'set-hitl',
      '--root',
      '.atd',
      '--project',
      'P1',
      '--enable',
      'requirement,cases',
      '--disable',
      'strategy',
      '--json',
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
  assert.ok(text.includes('不得在“新建全新测试设计”和“变更现有基线”之间静默选择'));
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

test('execution tools forward plan to the CLI', () => {
  const specs = new Map(toolSpecs().map((spec) => [spec.name, spec]));
  for (const name of ['atd_execute_automation', 'atd_record_execution']) {
    const parameters = specs.get(name)?.parameters ?? {};
    assert.equal(parameters['plan']?.type, 'string', `${name} plan parameter`);
  }

  const incrementalPlan =
    'artifacts/automation-plan-incremental-ir.json';
  const executeArgs = buildArgs('atd_execute_automation', {
    run_dir: 'r',
    plan: incrementalPlan,
  });
  assert.ok(executeArgs.includes('--plan'), executeArgs.join(' '));
  assert.ok(executeArgs.includes(incrementalPlan), executeArgs.join(' '));

  const recordArgs = buildArgs('atd_record_execution', {
    run_dir: 'r',
    raw: 'raw.json',
    plan: incrementalPlan,
  });
  assert.ok(recordArgs.includes('--plan'), recordArgs.join(' '));
  assert.ok(recordArgs.includes(incrementalPlan), recordArgs.join(' '));
});
