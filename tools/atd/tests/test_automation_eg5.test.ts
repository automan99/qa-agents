import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { loadJson, writeJsonAtomic } from '../common.js';
import { checkAutomationPublishGate } from '../automation_publish_gate.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';

type Dict = Record<string, unknown>;

function readJson(path: string): Dict {
  return loadJson(path);
}

/** 一条 schema 合法的 open 决策；`listDecisions` 只统计能通过校验的记录。 */
function openDecision(): Dict {
  return {
    schema_version: '1.0',
    decision_id: 'DEC-TEST-1',
    run_id: 'RUN-DELIVERY',
    project_id: 'PROJ-1',
    phase: 'A9',
    agent: null,
    kind: 'confirm',
    question: '可以发布吗？',
    context: null,
    options: [{ id: 'yes', label: '可以' }],
    allow_custom: false,
    blocking: true,
    dedupe_key: null,
    source_refs: [],
    status: 'open',
    answer: null,
    answered_via: null,
    answered_by: null,
    created_at: '2026-12-05T10:00:00Z',
    answered_at: null,
    expires_at: null,
    consumed_at: null,
  };
}

test('E-G5 passes a complete assurance run', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'pytest-local',
  });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_scope, 'assurance');
  assert.equal(result.assurance_open, false);
});

test('E-G5 blocks mock evidence in assurance scope', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'mock-pytest',
  });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.ok(result.blockers.includes('mock_evidence_requires_conformance'));
});

test('E-G5 contract scope allows mock but records assurance_open', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const result = checkAutomationPublishGate({ runDir: run.runDir, gate: 'E-G5' });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_open, true);
});

test('E-G5 blocks review hash mismatch, unapproved artifacts, and open decisions', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const artifacts = join(run.runDir, 'artifacts');
  const reviewPath = join(artifacts, 'automation-review-report.json');

  // 1. 评审报告绑定的输入哈希被篡改。
  const review = readJson(reviewPath);
  review['input_manifest_hash'] = 'sha256:' + '0'.repeat(64);
  writeJsonAtomic(reviewPath, review);
  const mismatch = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.equal(mismatch.status, 'fail');
  assert.ok(mismatch.blockers.includes('review_input_hash_mismatch'));

  // 恢复原始哈希。
  review['input_manifest_hash'] = run.reviewHash;
  writeJsonAtomic(reviewPath, review);

  // 2. code-manifest 未批准。
  const manifestPath = join(artifacts, 'code-manifest.json');
  const manifest = readJson(manifestPath);
  manifest['status'] = 'draft';
  writeJsonAtomic(manifestPath, manifest);
  const unapproved = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.ok(
    unapproved.blockers.includes('artifact_not_approved: code-manifest.json'),
  );

  manifest['status'] = 'approved';
  writeJsonAtomic(manifestPath, manifest);

  // 3. 存在 open decision。
  await mkdir(join(run.runDir, 'decisions'), { recursive: true });
  writeJsonAtomic(
    join(run.runDir, 'decisions', 'DEC-TEST-1.json'),
    openDecision(),
  );
  const blocked = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.ok(blocked.blockers.includes('open_decision'));
});
