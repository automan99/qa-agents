import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { loadDag } from '../scheduler.js';
import { generateDshWorkflow } from '../workflow_gen.js';
import { repoPath, runScript, tempDir } from './helpers.js';

type JsonObject = Record<string, unknown>;

const DAG = repoPath('orchestration', 'dag', 'first-design.yaml');
const CHANGE_DAG = repoPath('orchestration', 'dag', 'change.yaml');

test('workflow is marked candidate', () => {
  const workflow = generateDshWorkflow(loadDag(DAG));
  assert.equal(workflow['status'], 'candidate_unverified');
  assert.equal(workflow['workflow_id'], 'first-design');
});

test('workflow contains required node types', () => {
  const workflow = generateDshWorkflow(loadDag(DAG));
  const types = new Set(
    (workflow['nodes'] as JsonObject[]).map((node) => String(node['type'])),
  );
  for (const required of ['task', 'parallel', 'loop', 'human_approval']) {
    assert.ok(types.has(required), required);
  }
});

test('review depends on merge and human approval on leaf', () => {
  const workflow = generateDshWorkflow(loadDag(DAG));
  const nodes = Object.fromEntries(
    (workflow['nodes'] as JsonObject[]).map((node) => [String(node['id']), node]),
  );
  assert.ok((nodes['A8']['depends_on'] as string[]).includes('MERGE-CASES'));
  assert.ok((nodes['HUMAN-APPROVAL']['depends_on'] as string[]).includes('A9'));
});

test('all dependencies resolve', () => {
  for (const dagPath of [DAG, CHANGE_DAG]) {
    const workflow = generateDshWorkflow(loadDag(dagPath));
    const nodes = workflow['nodes'] as JsonObject[];
    const ids = new Set(nodes.map((node) => String(node['id'])));
    for (const node of nodes) {
      for (const dependency of (node['depends_on'] as unknown[]) ?? []) {
        assert.ok(ids.has(String(dependency)), `${String(node['id'])} -> ${String(dependency)}`);
      }
    }
  }
});

test('playbook mentions all phases and gates', () => {
  const text = readFileSync(
    repoPath('packaging', 'claude-code', 'commands', 'design.md'),
    'utf8',
  );
  for (const phase of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9']) {
    assert.ok(text.includes(phase), phase);
  }
  for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5']) {
    assert.ok(text.includes(gate), gate);
  }
});

test('build emits candidate workflow', async (t) => {
  const tmp = await tempDir(t);
  const out = join(tmp.path, 'dist');
  const result = await runScript(
    'build.mjs',
    ['--target', 'all', '--out', out],
    { timeout: 600_000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const path = join(out, 'dsh', 'workflows', 'first-design.candidate.yaml');
  const data = parseYaml(readFileSync(path, 'utf8'));
  assert.equal(data['status'], 'candidate_unverified');
});
