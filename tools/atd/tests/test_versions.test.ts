import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { initRun } from '../init_run.js';
import { loadVersions } from '../versions.js';
import { repoPath, runScript, tempDir } from './helpers.js';

test('load versions', () => {
  const versions = loadVersions();
  assert.ok('core_schema_version' in versions);
  assert.ok('adapter_claude_code' in versions);
});

test('run manifest uses locked versions', async (t) => {
  const versions = loadVersions();
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, 'x', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  assert.equal(run['schema_version'], versions['core_schema_version']);
  assert.equal(run['tool_contract_version'], versions['tool_contract_version']);
});

test('tool contract matches lock', () => {
  const versions = loadVersions();
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(contract['contract_version'], versions['tool_contract_version']);
});

test('plugin version matches lock', async (t) => {
  const versions = loadVersions();
  const dir = await tempDir(t);
  const out = join(dir.path, 'dist');
  const result = await runScript('build.mjs', [
    '--target',
    'claude-code',
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(
    readFileSync(join(out, 'claude-code', '.claude-plugin', 'plugin.json'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(manifest['version'], versions['adapter_claude_code']);
});

test('progress tools in contract', () => {
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as {
    contract_version: string;
    tools: Array<{ name: string; inputs: string[] }>;
  };
  const names = new Set(contract.tools.map((tool) => tool.name));
  for (const required of [
    'atd.emit_event',
    'atd.update_module',
    'atd.run_status',
    'atd.run_card',
  ]) {
    assert.ok(names.has(required), required);
  }
  assert.equal(contract.contract_version, '1.21');
  const updatePhase = contract.tools.find((tool) => tool.name === 'atd.update_phase');
  assert.ok(updatePhase);
  assert.ok(updatePhase.inputs.includes('agent?'));
});

test('P5 review, flake, and change-set tools in contract', () => {
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as {
    tools: Array<{ name: string; inputs: string[] }>;
  };
  const names = new Set(contract.tools.map((tool) => tool.name));
  for (const required of [
    'atd.analyze_flakes',
    'atd.automation_change_set',
    'atd.automation_review_input',
  ]) {
    assert.ok(names.has(required), required);
  }
  const gate = contract.tools.find(
    (tool) => tool.name === 'atd.check_automation_gate',
  );
  assert.ok(gate);
  assert.ok(gate.inputs.includes('allow_flaky?'));
  const execute = contract.tools.find(
    (tool) => tool.name === 'atd.execute_automation',
  );
  assert.ok(execute);
  assert.ok(execute.inputs.includes('append?'));
});

test('P5.5 incremental automation tools in contract', () => {  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as {
    contract_version: string;
    tools: Array<{ name: string; inputs: string[] }>;
  };
  assert.equal(contract.contract_version, '1.21');
  const names = new Set(contract.tools.map((tool) => tool.name));
  for (const required of [
    'atd.plan_incremental_automation',
    'atd.scaffold_incremental_automation',
  ]) {
    assert.ok(names.has(required), required);
  }
  const plan = contract.tools.find(
    (tool) => tool.name === 'atd.plan_incremental_automation',
  );
  assert.ok(plan);
  assert.ok(plan.inputs.includes('change_set?'));
  assert.ok(plan.inputs.includes('code_root?'));
});

test('run manifest schema allows hitl and awaiting_review', () => {
  const schema = JSON.parse(
    readFileSync(repoPath('schemas/run-manifest.schema.json'), 'utf8'),
  ) as Record<string, any>;
  const statuses = schema.properties.phases.additionalProperties.properties
    .status.enum as string[];
  assert.ok(statuses.includes('awaiting_review'));
  assert.ok('hitl' in schema.properties);
});

test('review, hitl, and phase-advance semantics are in the contract', () => {
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as { tools: Array<{ name: string; inputs: string[] }> };
  const names = new Set(contract.tools.map((tool) => tool.name));
  for (const name of [
    'atd.open_review',
    'atd.get_review',
    'atd.list_reviews',
    'atd.mark_review_item',
    'atd.unmark_review_item',
    'atd.submit_review',
    'atd.reopen_review',
    'atd.check_review',
    'atd.cancel_review',
    'atd.get_hitl',
    'atd.set_hitl',
  ]) {
    assert.ok(names.has(name), name);
  }
});

test('automation coverage tool is in the contract', () => {
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as {
    contract_version: string;
    tools: Array<{ name: string; inputs: string[]; outputs: string[] }>;
  };
  assert.equal(contract.contract_version, '1.21');
  const coverage = contract.tools.find(
    (tool) => tool.name === 'atd.build_automation_coverage',
  );
  assert.ok(coverage);
  assert.ok(coverage.inputs.includes('run_dir'));
  assert.ok(coverage.outputs.includes('automation-coverage-ir.json'));
});

test('publish automation tool is in the contract', () => {
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as {
    contract_version: string;
    tools: Array<{ name: string; inputs: string[]; outputs: string[] }>;
  };
  assert.equal(contract.contract_version, '1.21');
  const publish = contract.tools.find(
    (tool) => tool.name === 'atd.publish_automation_code',
  );
  assert.ok(publish);
  assert.ok(publish.inputs.includes('run_dir'));
  assert.ok(publish.inputs.includes('target_root?'));
  assert.ok(publish.inputs.includes('apply?'));
  assert.ok(publish.outputs.includes('publish-record-ir.json'));
});

test('asset tools are in the contract', () => {
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as {
    contract_version: string;
    tools: Array<{ name: string; inputs: string[]; outputs: string[] }>;
  };
  assert.equal(contract.contract_version, '1.21');
  const names = new Set(contract.tools.map((tool) => tool.name));
  const required: Record<string, string[]> = {
    'atd.import_environment_profile': [
      'run_dir',
      'project_id',
      'file',
      'task_id?',
      'apply?',
    ],
    'atd.create_case_set_manifest': ['source_root', 'source_format?', 'apply?'],
    'atd.validate_case_set_manifest': ['source_root'],
    'atd.scaffold_keyword': [
      'run_dir',
      'keyword_id',
      'keywords_root?',
      'apply?',
    ],
    'atd.verify_keyword': [
      'run_dir',
      'keyword_id?',
      'keywords_root?',
      'apply?',
      'with_execution?',
    ],
  };
  for (const [name, inputs] of Object.entries(required)) {
    assert.ok(names.has(name), name);
    const tool = contract.tools.find((item) => item.name === name);
    assert.ok(tool);
    assert.deepEqual(tool.inputs, inputs);
  }
});

test('automation baseline seal/verify tools are in the contract', () => {
  const contract = JSON.parse(
    readFileSync(repoPath('tools', 'atd', 'tool_contract.json'), 'utf8'),
  ) as {
    contract_version: string;
    tools: Array<{
      name: string;
      inputs: string[];
      outputs: string[];
    }>;
  };
  assert.equal(contract.contract_version, '1.21');
  const names = new Set(contract.tools.map((tool) => tool.name));
  for (const name of [
    'atd.seal_automation_baseline',
    'atd.verify_automation_baseline',
  ]) {
    assert.ok(names.has(name), name);
  }

  const seal = contract.tools.find(
    (tool) => tool.name === 'atd.seal_automation_baseline',
  );
  assert.ok(seal);
  assert.deepEqual(seal.inputs, ['run_dir', 'baseline_dir']);
  assert.ok(seal.outputs.includes('automation-baseline-ir.json'));
  assert.ok(seal.outputs.includes('automation-baseline.json'));

  const verify = contract.tools.find(
    (tool) => tool.name === 'atd.verify_automation_baseline',
  );
  assert.ok(verify);
  assert.deepEqual(verify.inputs, ['baseline_dir', 'target_root?']);

  const preflight = contract.tools.find(
    (tool) => tool.name === 'atd.preflight_execution',
  );
  assert.ok(preflight);
  assert.ok(preflight.inputs.includes('env_profile?'));
  const execute = contract.tools.find(
    (tool) => tool.name === 'atd.execute_automation',
  );
  assert.ok(execute);
  assert.ok(execute.inputs.includes('env_profile?'));
});
