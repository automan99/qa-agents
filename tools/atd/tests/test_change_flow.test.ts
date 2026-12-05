import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { check_gate } from '../gate.js';
import { loadDag } from '../scheduler.js';
import { generateDshWorkflow } from '../workflow_gen.js';
import { repoPath, runScript, tempDir } from './helpers.js';

const CHANGE_DAG = repoPath('orchestration', 'dag', 'change.yaml');

test('change dag has expected stages', () => {
  const dag = loadDag(CHANGE_DAG);
  const ids = (dag['nodes'] as Array<{ id: string }>).map((node) => node['id']);
  assert.equal(ids[0], 'C1');
  for (const stage of ['C1', 'C2', 'C3', 'C4', 'C5', 'C6']) {
    assert.ok(ids.includes(stage), stage);
  }
  assert.equal((dag['repair_loop'] as Record<string, unknown>)['max_rounds'], 2);
});

test('change workflow is candidate', () => {
  const workflow = generateDshWorkflow(loadDag(CHANGE_DAG));
  assert.equal(workflow['workflow_id'], 'change');
  assert.equal(workflow['status'], 'candidate_unverified');
  const types = new Set(
    (workflow['nodes'] as Array<{ type: string }>).map((node) => node['type']),
  );
  for (const type of ['task', 'parallel', 'loop', 'human_approval']) {
    assert.ok(types.has(type), type);
  }
});

test('change playbook exists', () => {
  const text = readFileSync(
    repoPath('packaging/claude-code/commands/change.md'),
    'utf8',
  );
  for (const stage of ['C1', 'C2', 'C3', 'C4', 'C5', 'C6']) {
    assert.ok(text.includes(stage), stage);
  }
  assert.ok(text.toLowerCase().includes('impact'));
  assert.ok(text.toLowerCase().includes('baseline'));
});

test('build emits change workflow', async (t) => {
  const tmp = await tempDir(t);
  const out = join(tmp.path, 'dist');
  const result = await runScript('build.mjs', [
    '--target',
    'dsh',
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const path = join(out, 'dsh', 'workflows', 'change.candidate.yaml');
  assert.ok((await import('node:fs')).existsSync(path));
  const data = parseYaml(readFileSync(path, 'utf8'));
  assert.equal(data['status'], 'candidate_unverified');
});

test('c-g4 fails on review verdict', () => {
  const result = check_gate('C-G4', {
    unaffected_verification: { verification_status: 'pass' },
    regression_report: {
      verdict: 'review',
      review_status: 'COMPLETE',
      unaffected_assets_verified: false,
      regressions: [],
    },
  });
  assert.equal(result['status'], 'fail');
});

test('c-g4 passes on clean report', () => {
  const result = check_gate('C-G4', {
    unaffected_verification: { verification_status: 'pass' },
    regression_report: {
      verdict: 'pass',
      review_status: 'COMPLETE',
      unaffected_assets_verified: true,
      regressions: [],
    },
  });
  assert.equal(result['status'], 'pass');
});

test('c-g4 blocks missing verification', () => {
  const result = check_gate('C-G4', {
    regression_report: {
      verdict: 'pass',
      review_status: 'COMPLETE',
      unaffected_assets_verified: true,
      regressions: [],
    },
  });
  assert.equal(result['status'], 'fail');
});

test('c-g1 blocks unresolved conflict', () => {
  const result = check_gate('C-G1', {
    change_ir: {
      changes: [
        {
          change_id: 'CHG-1',
          change_type: 'CONFLICT',
          requires_confirmation: true,
        },
      ],
    },
  });
  assert.equal(result['status'], 'fail');
});

test('c-g1 passes clean change', () => {
  const result = check_gate('C-G1', {
    change_ir: {
      changes: [
        {
          change_id: 'CHG-1',
          change_type: 'MODIFY',
          requires_confirmation: false,
        },
      ],
    },
  });
  assert.equal(result['status'], 'pass');
});
