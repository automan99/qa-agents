import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath } from './helpers.js';

type Dict = Record<string, any>;

interface DagNode {
  id: string;
  name?: string;
  depends_on?: string[];
  gate_after?: string;
}

interface DagGate {
  id: string;
  after?: string | string[];
}

interface Dag {
  id: string;
  nodes: DagNode[];
  gates: DagGate[];
}

const AUTOMATION_DAG = 'orchestration/dag/automation.yaml';
const AUTOMATION_CHANGE_DAG = 'orchestration/dag/automation-change.yaml';
const RUNTIME_CONTRACT = 'runtime/contracts/runtime-contract.md';
const WORKFLOW_TOOL = 'packaging/dsh/workflow-tool.js';
const AUTOMATION_WORKFLOW = 'packaging/dsh/workflows/automation.workflow.js';
const AUTOMATION_CHANGE_WORKFLOW =
  'packaging/dsh/workflows/automation-change.workflow.js';

function loadText(relativePath: string): string {
  return readFileSync(repoPath(relativePath), 'utf8');
}

function loadYaml(relativePath: string): Dict {
  return parseYaml(loadText(relativePath));
}

function gateAfterIds(gate: DagGate): string[] {
  if (!gate.after) return [];
  return Array.isArray(gate.after) ? gate.after : [gate.after];
}

function assertDag(
  dag: Dag,
  expectedId: string,
  nodeIds: string[],
  gateIds: string[],
): void {
  assert.equal(dag.id, expectedId);
  assert.ok(Array.isArray(dag.nodes) && dag.nodes.length > 0, 'nodes');
  assert.ok(Array.isArray(dag.gates) && dag.gates.length > 0, 'gates');

  const ids = new Set(dag.nodes.map((node) => node.id));
  for (const id of nodeIds) {
    assert.ok(ids.has(id), `缺少节点 ${id}`);
  }
  for (const node of dag.nodes) {
    for (const dependency of node.depends_on ?? []) {
      assert.ok(
        ids.has(dependency),
        `${node.id} 的 depends_on 指向不存在的节点 ${dependency}`,
      );
    }
  }

  const gateSet = new Set(dag.gates.map((gate) => gate.id));
  for (const id of gateIds) {
    assert.ok(gateSet.has(id), `缺少门禁 ${id}`);
  }
  for (const gate of dag.gates) {
    for (const afterId of gateAfterIds(gate)) {
      assert.ok(
        ids.has(afterId),
        `${gate.id} 的 after 指向不存在的节点 ${afterId}`,
      );
    }
  }
}

test('automation DAG parses and covers E1-E12', () => {
  assertDag(
    loadYaml(AUTOMATION_DAG) as Dag,
    'automation',
    [
      'E1',
      'E2',
      'E3',
      'E3.5',
      'E4',
      'E5',
      'E6',
      'E7',
      'E8',
      'E9',
      'E10',
      'E11',
      'E11.5',
      'E12',
    ],
    ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5'],
  );
});

test('automation DAG orders E-G5 after review and seal/publish after the gate', () => {
  const dag = loadYaml(AUTOMATION_DAG) as Dag;
  const gate = dag.gates.find((item) => item.id === 'E-G5');
  assert.equal(gateAfterIds(gate!)[0], 'E11.5');
  const gateNode = dag.nodes.find((node) => node.id === 'E11.5');
  assert.ok(gateNode, 'missing gate checkpoint E11.5');
  assert.deepEqual(gateNode.depends_on, ['E11']);
  assert.equal(gateNode.gate_after, 'E-G5');
  const seal = dag.nodes.find((node) => node.id === 'E12');
  assert.ok(seal, 'missing seal/publish node E12');
  assert.deepEqual(seal.depends_on, ['E11.5']);
  assert.equal(seal.gate_after, undefined);
});

test('automation-change DAG parses and covers E-C1-E-C6 with E-C-G5 seal', () => {
  const dag = loadYaml(AUTOMATION_CHANGE_DAG) as Dag;
  assertDag(
    dag,
    'automation-change',
    ['E-C1', 'E-C2', 'E-C3', 'E-C4', 'E-C5', 'E-C5.5', 'E-C6'],
    ['E-C-G1', 'E-C-G2', 'E-C-G3', 'E-C-G4', 'E-C-G5'],
  );
  const seal = dag.nodes.find((node) => node.id === 'E-C6');
  assert.ok(seal, 'missing seal node E-C6');
  assert.match(String(seal.name), /seal/i);
  assert.ok(
    loadText(AUTOMATION_CHANGE_DAG).includes('automation-baseline-manifest.json'),
    'seal node must emit automation-baseline-manifest.json',
  );
});

test('automation-change DAG orders E-C-G5 after review and seal after the gate', () => {
  const dag = loadYaml(AUTOMATION_CHANGE_DAG) as Dag;
  const gate = dag.gates.find((item) => item.id === 'E-C-G5');
  assert.equal(gateAfterIds(gate!)[0], 'E-C5.5');
  const gateNode = dag.nodes.find((node) => node.id === 'E-C5.5');
  assert.ok(gateNode, 'missing gate checkpoint E-C5.5');
  assert.deepEqual(gateNode.depends_on, ['E-C5']);
  assert.equal(gateNode.gate_after, 'E-C-G5');
  const seal = dag.nodes.find((node) => node.id === 'E-C6');
  assert.ok(seal);
  assert.deepEqual(seal.depends_on, ['E-C5.5']);
  assert.equal(seal.gate_after, undefined);
});

test('automation DAG notes no longer claim E-G5/publish unimplemented', () => {
  const source = loadText(AUTOMATION_DAG);
  assert.equal(source.includes('尚未实现'), false);
  // publish 默认执行复制，--dry-run 才是显式预演。
  assert.equal(/默认 dry-run/.test(source), false);
  assert.ok(source.includes('默认执行复制'));
  // 真实非目标仍保留：environment-profile-ir 尚未接入工具平面。
  assert.ok(source.includes('environment-profile'));
});

test('automation workflow notes acknowledge approval, E-G5, seal and publish', () => {
  const source = loadText(AUTOMATION_WORKFLOW);
  assert.equal(source.includes('尚未实现'), false);
  for (const token of [
    'atd_approve_automation_artifacts',
    'atd_build_automation_coverage',
    'E-G5',
    'seal-automation-baseline',
    'publish-automation-code',
  ]) {
    assert.ok(source.includes(token), token);
  }
});

test('incremental workflow meta includes E-C-G5 and seal phases in order', () => {
  const source = loadText('packaging/dsh/lib/automation-workflow.js');
  assert.ok(source.includes('E-C-G5'));
  const position = (needle: string): number => {
    const index = source.indexOf(needle);
    assert.ok(index >= 0, `meta must contain ${needle}`);
    return index;
  };
  assert.ok(position('E-C 预审批') < position('E-C5 回归评审'));
  assert.ok(position('E-C5 回归评审') < position('E-C 后审批'));
  assert.ok(position('E-C 后审批') < position('E-C-G5 增量封存门禁'));
  assert.ok(position('E-C-G5 增量封存门禁') < position('封存增量基线'));
});

test('automation workflow meta documents the E1-E9/E11 path and E12/E-G5 via CLI', () => {
  const source = loadText('packaging/dsh/lib/automation-workflow.js');
  assert.ok(source.includes('E1–E9、E11'));
  assert.ok(source.includes('E10'));
  assert.ok(source.includes('E12/E-G5'));
});

test('DSH workflow tool descriptions match the executed workflow range', () => {
  const source = loadText('packaging/dsh/workflow-tool.js');
  assert.ok(source.includes('E1–E9、E11'), 'full workflow description');
  assert.ok(source.includes('E-C-G1–E-C-G5'), 'incremental workflow description');
  assert.equal(source.includes('ATD E1–E12'), false);
});

test('runtime contract documents the ExecutionAdapter', () => {
  const contract = loadText(RUNTIME_CONTRACT);
  for (const token of [
    'ExecutionAdapter',
    'preflight',
    'execute',
    'mock-pytest',
    'pytest-local',
  ]) {
    assert.ok(contract.includes(token), token);
  }
});

test('workflow tool registers the automation workflow tools', () => {
  const source = loadText(WORKFLOW_TOOL);
  for (const name of [
    'atd_run_automation_workflow',
    'atd_run_automation_change_workflow',
  ]) {
    assert.ok(source.includes(name), name);
  }
});

test('automation workflow file references the expected atd tools', () => {
  const source = loadText(AUTOMATION_WORKFLOW);
  for (const name of [
    'atd_derive_automation_design',
    'atd_check_automation_gate',
    'atd_plan_automation',
    'atd_scaffold_automation',
    'atd_sync_automation_code',
    'atd_validate_code',
    'atd_preflight_execution',
    'atd_execute_automation',
    'atd_analyze_flakes',
    'atd_approve_automation_artifacts',
    'atd_build_automation_coverage',
    'atd_automation_review_input',
  ]) {
    assert.ok(source.includes(name), name);
  }
  // 发布保持在显式 CLI：全量工作流不自动调用发布工具。
  assert.equal(source.includes('atd_publish_automation_code'), false);
  assert.ok(source.includes("provider || 'mock-pytest'"));
});

test('automation workflow orders pre-approval and coverage before the review', () => {
  const source = loadText(AUTOMATION_WORKFLOW);
  const position = (needle: string): number => {
    const index = source.indexOf(needle);
    assert.ok(index >= 0, `workflow must contain ${needle}`);
    return index;
  };

  const execution = position('phase(\'E8-E9');
  const preApproval = position('--phase pre-review');
  const coverage = position('atd_build_automation_coverage');
  const review = position('automation-review-report.json');
  const eg4 = position('--gate E-G4');

  assert.ok(execution < preApproval, 'pre-review approval must follow execution');
  assert.ok(preApproval < review, 'pre-review approval must precede the review report');
  assert.ok(
    preApproval < coverage,
    'pre-review approval must precede the coverage build',
  );
  assert.ok(coverage < review, 'coverage must be built before the review report');
  assert.ok(review < eg4, 'E-G4 must run after the review report');
});

test('automation-change workflow file references the expected atd tools', () => {
  const source = loadText(AUTOMATION_CHANGE_WORKFLOW);
  for (const name of [
    'atd_automation_change_set',
    'atd_plan_incremental_automation',
    'atd_scaffold_incremental_automation',
    'atd_sync_automation_code',
    'atd_validate_code',
    'atd_check_automation_gate',
    'atd_preflight_execution',
    'atd_execute_automation',
    'atd_analyze_flakes',
    'atd_automation_review_input',
  ]) {
    assert.ok(source.includes(name), name);
  }
});

test('automation-change workflow calls E-C-G1..E-C-G5 then seals, never publishes', () => {
  const source = loadText(AUTOMATION_CHANGE_WORKFLOW);
  for (const gate of ['E-C-G1', 'E-C-G2', 'E-C-G3', 'E-C-G4', 'E-C-G5']) {
    assert.ok(source.includes(`--gate ${gate}`), gate);
  }
  // E-C-G5 只允许封存新基线；目标仓库只能由显式 publish-automation-code 修改。
  assert.ok(source.includes('atd_seal_automation_baseline'));
  assert.equal(source.includes('atd_publish_automation_code'), false);
  assert.equal(source.includes('publish-automation-code'), false);
});

test('DSH gate tool accepts baseline_dir and change_set', () => {
  const source = loadText('packaging/dsh/lib/tools.js');
  const start = source.indexOf("name: 'atd_check_automation_gate'");
  assert.ok(start >= 0, 'atd_check_automation_gate spec must exist');
  const next = source.indexOf("name: '", start + 10);
  const block = source.slice(start, next > start ? next : undefined);
  assert.ok(block.includes('baseline_dir'), 'baseline_dir parameter');
  assert.ok(block.includes('change_set'), 'change_set parameter');
  assert.ok(
    block.includes("pushOptional(argv, '--baseline-dir'"),
    '--baseline-dir buildArgs',
  );
  assert.ok(
    block.includes("pushOptional(argv, '--change-set'"),
    '--change-set buildArgs',
  );
});

test('DSH registers the baseline seal tool', () => {
  const source = loadText('packaging/dsh/lib/tools.js');
  assert.ok(source.includes("name: 'atd_seal_automation_baseline'"));
  assert.ok(source.includes("'seal-automation-baseline'"));
});

test('automation-change DAG and workflow no longer claim E-C gates are unimplemented', () => {
  for (const source of [
    loadText(AUTOMATION_CHANGE_DAG),
    loadText(AUTOMATION_CHANGE_WORKFLOW),
  ]) {
    assert.equal(source.includes('尚未实现'), false);
  }
});

test('automation-change workflow orders pre-approval, coverage, review, post-approval, E-C-G5, seal', () => {
  const source = loadText(AUTOMATION_CHANGE_WORKFLOW);
  const position = (needle: string): number => {
    const index = source.indexOf(needle);
    assert.ok(index >= 0, `workflow must contain ${needle}`);
    return index;
  };

  const preApproval = position('--phase pre-review');
  const coverage = position('atd_build_automation_coverage');
  const review = position('automation-review-report.json');
  const postApproval = position('--phase post-review');
  const ecg5 = position('--gate E-C-G5');
  const seal = position('atd_seal_automation_baseline');

  assert.ok(preApproval < coverage, 'pre-review approval must precede coverage build');
  assert.ok(coverage < review, 'coverage must be built before the review report');
  assert.ok(review < postApproval, 'post-review approval must follow the review');
  assert.ok(postApproval < ecg5, 'post-review approval must precede E-C-G5');
  assert.ok(ecg5 < seal, 'E-C-G5 must precede seal');
});

test('workflow definitions stay static and start no processes', () => {
  const self = readFileSync(new URL(import.meta.url), 'utf8');
  const sources = [
    loadText(AUTOMATION_WORKFLOW),
    loadText(AUTOMATION_CHANGE_WORKFLOW),
    loadText(WORKFLOW_TOOL),
    self,
  ];
  // 用字符串拼接避免断言自身命中这些关键字。
  const forbidden = ['child' + '_process', 'spawn' + 'Sync', 'exec' + 'FileSync'];
  for (const source of sources) {
    for (const token of forbidden) {
      assert.equal(source.includes(token), false, token);
    }
  }
});
