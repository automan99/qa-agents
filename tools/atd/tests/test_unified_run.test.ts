import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

function loadText(relativePath: string): string {
  return readFileSync(repoPath(relativePath), 'utf8');
}

/** 截取一个 defineTool 注册块，避免相邻工具的参数字段误命中。 */
function toolBlock(source: string, name: string): string {
  const start = source.indexOf(`name: '${name}'`);
  assert.notEqual(start, -1, `缺少工作流工具 ${name}`);
  const rest = source.slice(start);
  const next = rest.indexOf("name: 'atd_", 1);
  return next === -1 ? rest : rest.slice(0, next);
}

test('atd_run_workflow is registered with all dispatch targets', () => {
  const source = loadText('packaging/dsh/workflow-tool.js');
  assert.ok(source.includes("name: 'atd_run_workflow'"));
  for (const target of [
    'runAutomationWorkflow',
    'runAutomationChangeWorkflow',
    'runDesignWorkflow',
    '/atd-test-design:change',
  ]) {
    assert.ok(source.includes(target), `缺少派发目标 ${target}`);
  }
  assert.ok(source.includes('requires_confirmation: true'));
  assert.ok(source.includes('requires_run_init: true'));
  assert.ok(source.includes('requires_baseline: true'));
});

test('status command documents read-only status commands', () => {
  const source = loadText('packaging/claude-code/commands/status.md');
  for (const token of ['run-status', 'run-card', 'plan-workflow']) {
    assert.ok(source.includes(token), token);
  }
  assert.ok(source.includes('只读'));
});

test('automation-change workflow supports explicit publish and seal', () => {
  const source = loadText(
    'packaging/dsh/workflows/automation-change.workflow.js',
  );
  for (const token of [
    'atd_publish_automation_code',
    'atd_seal_automation_baseline',
    'E-G5',
  ]) {
    assert.ok(source.includes(token), token);
  }
  assert.ok(source.includes("gates.E_G5 = 'pending'"));
});

test('automation-change tool forwards publish parameters', () => {
  const source = loadText('packaging/dsh/workflow-tool.js');
  const block = toolBlock(source, 'atd_run_automation_change_workflow');
  for (const parameter of ['publish', 'target_root', 'baseline_dir']) {
    assert.ok(
      new RegExp(`\\b${parameter}:`).test(block),
      `${parameter} 必须出现在 atd_run_automation_change_workflow 参数中`,
    );
  }
});

test('unified run test stays static and starts no processes', () => {
  const self = readFileSync(new URL(import.meta.url), 'utf8');
  const forbidden = ['child' + '_process', 'spawn' + 'Sync', 'exec' + 'FileSync'];
  for (const token of forbidden) {
    assert.equal(self.includes(token), false, token);
  }
});
