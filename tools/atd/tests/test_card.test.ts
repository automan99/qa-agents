import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { appendEvent } from '../audit.js';
import { buildRunCard, loadConsoleInfo, renderRunCard } from '../card.js';
import { askDecision } from '../decisions.js';
import { openReview } from '../hitl.js';
import { initRun } from '../init_run.js';
import { recordGate, updatePhase } from '../run_state.js';
import { runCli, tempDir } from './helpers.js';

function writeModuleFiles(runDir: string, total: number, finished: number): void {
  const modules: Record<string, Record<string, unknown>> = {};
  const progress: Record<string, Record<string, unknown>> = {};
  for (let index = 0; index < total; index += 1) {
    modules[`m${index}`] = {};
    progress[`m${index}`] = {
      status: index < finished ? 'passed' : 'pending',
    };
  }
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  writeFileSync(
    join(runDir, 'artifacts', 'module-plan.json'),
    JSON.stringify({ modules }),
    'utf8',
  );
  writeFileSync(
    join(runDir, 'artifacts', 'module-progress.json'),
    JSON.stringify({ modules: progress }),
    'utf8',
  );
}

function ancestor(path: string, count: number): string {
  let current = path;
  for (let index = 0; index < count; index += 1) current = dirname(current);
  return current;
}

async function makeRun(root: string, runId = 'RUN-1'): Promise<string> {
  const doc = join(root, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  return initRun(join(root, '.atd'), 'P1', runId, [doc]);
}

test('first design card and console link', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  updatePhase(runDir, 'A1', 'passed');
  updatePhase(runDir, 'A3', 'passed');
  updatePhase(runDir, 'A5', 'running');
  recordGate(runDir, 'G1', 'pass');
  recordGate(runDir, 'G2', 'pass');
  writeModuleFiles(runDir, 8, 3);
  appendEvent(runDir, {
    event: 'decision_required',
    phase: 'A5',
    message: 'confirm',
  });
  const consolePath = join(ancestor(runDir, 4), 'console.json');
  writeFileSync(
    consolePath,
    JSON.stringify({
      port: 5174,
      token: 'secret',
      pid: 1,
      started_at: '2026-12-05T00:00:00Z',
    }),
    'utf8',
  );

  const info = loadConsoleInfo(runDir);
  const card = buildRunCard(runDir, info);
  assert.equal(card['run_id'], 'RUN-1');
  assert.equal(card['phase'], 'A5');
  assert.equal(card['modules_finished'], 3);
  assert.equal(card['modules_total'], 8);
  assert.equal(card['pending_decisions'], 1);
  const gates = card['gates'] as Record<string, string>;
  assert.equal(gates['G1'], 'pass');
  assert.equal(gates['G3'], 'running');
  assert.equal(gates['G4'], 'pending');
  assert.equal(
    card['console_url'],
    'http://127.0.0.1:5174/runs/P1/RUN-1?token=secret',
  );

  const markdown = renderRunCard(card);
  assert.ok(markdown.includes('**RUN-1 · A5** — 模块 3/8，待决策 1'));
  assert.ok(markdown.includes('G1 ✓ · G2 ✓ · G3 进行中 · G4 待定 · G5 待定'));
  assert.ok(markdown.includes('http://127.0.0.1:5174/runs/P1/RUN-1?token=secret'));
});

test('change run gate line', async (t) => {
  const dir = await tempDir(t);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-2', [doc], 'change');
  updatePhase(runDir, 'C2', 'running');
  recordGate(runDir, 'C-G1', 'pass');
  const card = buildRunCard(runDir);
  const gates = card['gates'] as Record<string, string>;
  assert.equal(gates['C-G1'], 'pass');
  assert.equal(gates['C-G4'], 'pending');
  const markdown = renderRunCard(card);
  assert.ok(markdown.includes('C-G1 ✓ · C-G4 待定'));
  assert.ok(markdown.includes('控制台未启动'));
  assert.ok(!markdown.includes('G5'));
});

test('console info missing or malformed', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  assert.equal(loadConsoleInfo(runDir), null);
  writeFileSync(join(ancestor(runDir, 4), 'console.json'), '{bad', 'utf8');
  assert.equal(loadConsoleInfo(runDir), null);
});

test('cli json and markdown', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  updatePhase(runDir, 'A1', 'passed');
  const jsonResult = await runCli(['run-card', '--run-dir', runDir, '--json']);
  assert.equal(jsonResult.status, 0, jsonResult.stderr);
  const card = JSON.parse(jsonResult.stdout) as Record<string, unknown>;
  assert.equal(card['run_id'], 'RUN-1');
  assert.ok('console_url' in card);

  const markdown = await runCli(['run-card', '--run-dir', runDir]);
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.ok(markdown.stdout.includes('RUN-1'));
  assert.ok(markdown.stdout.includes('控制台未启动'));
});

test('card counts open structured decisions instead of legacy pending', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  appendEvent(runDir, {
    event: 'decision_required', phase: 'A5', message: 'legacy',
  });
  askDecision(runDir, {
    phase: 'A5', kind: 'clarify', question: 'Q',
    options: [{ id: 'yes', label: '是' }],
  });
  const card = buildRunCard(runDir);
  assert.equal(card['pending_decisions'], 1);
});

test('run card counts pending reviews and renders the label', async (t) => {
  const dir = await tempDir(t);
  const runDir = await makeRun(dir.path);
  writeFileSync(
    join(runDir, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      schema_version: '2.0',
      test_cases: [{ case_id: 'TC-001', title: 'A' }],
    }),
    'utf8',
  );
  recordGate(runDir, 'G4', 'pass');
  openReview(runDir, { stage: 'cases' });
  const card = buildRunCard(runDir);
  assert.equal(card['pending_reviews'], 1);
  assert.match(renderRunCard(card), /待评审 1/);
});
