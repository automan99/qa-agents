import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { validateModelOutput } from '../model_output.js';
import { repoPath, runCli, runScript, tempDir } from './helpers.js';

const CLI = repoPath('tools', 'atd', 'cli.ts');
const CLI_SKIP = existsSync(CLI) ? false : '依赖 W5 tools/atd/cli.ts';
const FIXTURES = repoPath('evaluation', 'model-fixtures');
const HASH = 'sha256:' + 'a'.repeat(64);

function requirementIr(status = 'draft'): Record<string, unknown> {
  return {
    artifact_id: 'REQ-IR-MODEL',
    artifact_type: 'requirement_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'ORD-001@v1#规则' }],
    created_by: 'requirement-analyzer',
    created_at: '2026-12-04T00:00:00Z',
    version: 1,
    content_hash: HASH,
    status,
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    requirements: [
      {
        id: 'REQ-1',
        title: '订单最低金额',
        description: '普通用户订单金额不得低于 200 元。',
        type: 'functional',
        priority: 'P0',
        acceptance_criteria: ['199.99 元被拒绝', '200 元成功'],
        source_refs: [{ document: 'ORD-001@v1#规则' }],
        trust_level: 'explicit_requirement',
        confidence: 1,
        status: 'active',
      },
    ],
  };
}

test('valid draft response passes', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'requirement-ir.json');
  writeFileSync(path, JSON.stringify(requirementIr()), 'utf8');
  const result = validateModelOutput(path);
  assert.equal(result.status, 'pass', result.errors.join('; '));
});

test('model response must be draft', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'requirement-ir.json');
  writeFileSync(path, JSON.stringify(requirementIr('approved')), 'utf8');
  const result = validateModelOutput(path);
  assert.equal(result.status, 'fail');
  assert.ok(result.errors.some((error) => error.includes('draft')));
});

test('schema error is reported', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'requirement-ir.json');
  const data = requirementIr();
  data['requirements'] = [];
  writeFileSync(path, JSON.stringify(data), 'utf8');
  const result = validateModelOutput(path);
  assert.equal(result.status, 'fail');
  assert.ok(result.errors.length > 0);
});

test('validate model output cli', { skip: CLI_SKIP }, async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'requirement-ir.json');
  writeFileSync(path, JSON.stringify(requirementIr()), 'utf8');
  const result = await runCli(['validate-model-output', '--file', path]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout)['status'], 'pass');
});

test('recorded fixtures and manifest exist', () => {
  const manifest = join(FIXTURES, 'manifest.yaml');
  assert.ok(existsSync(manifest));
  const text = readFileSync(manifest, 'utf8');
  assert.ok(text.includes('live_model_verified: false'));
  for (const name of [
    'requirement-ir.json',
    'business-rule-ir.json',
    'requirement-quality-report.json',
    'conflict-ir.json',
  ]) {
    assert.ok(existsSync(join(FIXTURES, 'recorded', name)), name);
  }
});

test('model contract runner passes', async () => {
  const result = await runScript('evaluation/run_model_contract.ts', []);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['live_model_verified'], false);
  assert.equal(report['validated'], 4);
});

test('contract runner accepts alternate response dir', async (t) => {
  const dir = await tempDir(t);
  const responses = join(dir.path, 'captured');
  mkdirSync(responses);
  writeFileSync(
    join(responses, 'requirement-ir.json'),
    JSON.stringify(requirementIr()),
    'utf8',
  );
  const manifest = join(dir.path, 'manifest.yaml');
  writeFileSync(
    manifest,
    "version: '1.0'\n" +
      'provenance: live-recording\n' +
      'live_model_verified: false\n' +
      'agent: requirement-analyzer\n' +
      'responses:\n' +
      '  - file: requirement-ir.json\n' +
      '    artifact_type: requirement_ir\n',
    'utf8',
  );
  const result = await runScript('evaluation/run_model_contract.ts', [
    '--manifest',
    manifest,
    '--responses-dir',
    responses,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['validated'], 1);
});

test('live recorded model contract passes', async () => {
  const result = await runScript('evaluation/run_model_contract.ts', [
    '--manifest',
    join(FIXTURES, 'live', 'manifest.yaml'),
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report['status'], 'pass', JSON.stringify(report['errors']));
  assert.equal(report['live_model_verified'], true);
  assert.equal(report['validated'], 1);
});
