import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { loadJson, writeJsonAtomic } from '../common.js';
import { openReview, submitReview } from '../hitl.js';
import { initRun } from '../init_run.js';
import { runCli, tempDir } from './helpers.js';

async function makeRun(
  t: { after: (fn: () => void) => void },
  requirement = false,
): Promise<string> {
  const dir = await tempDir(t as never);
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# PRD', 'utf8');
  const runDir = initRun(join(dir.path, '.atd'), 'P1', 'RUN-1', [doc]);
  const run = loadJson(join(runDir, 'run.json'));
  run.hitl = { ...(run.hitl as Record<string, unknown>), requirement };
  writeJsonAtomic(join(runDir, 'run.json'), run);
  return runDir;
}

/** 最小但能真实通过 G1 的需求产物。 */
function writeRequirementArtifacts(runDir: string): void {
  writeJsonAtomic(join(runDir, 'artifacts', 'requirement-ir.json'), {
    artifact_type: 'requirement_ir',
    schema_version: '1.0',
    requirements: [
      {
        id: 'R-1',
        priority: 'P2',
        status: 'active',
        source_refs: [{ document: 'prd.md' }],
      },
    ],
  });
  writeJsonAtomic(join(runDir, 'artifacts', 'business-rule-ir.json'), {
    artifact_type: 'business_rule_ir',
    schema_version: '1.0',
    rules: [{ id: 'BR-1', text: 'a' }],
  });
}

function phaseStatus(runDir: string, phase: string): string | undefined {
  return (loadJson(join(runDir, 'run.json')).phases as any)?.[phase]?.status;
}

test('passing a HITL gate does not mark the phase passed before review', async (t) => {
  const runDir = await makeRun(t, true);
  writeRequirementArtifacts(runDir);

  const gate = await runCli([
    'check-gate',
    '--gate',
    'G1',
    '--run-dir',
    runDir,
  ]);
  assert.equal(gate.status, 0, gate.stderr);
  const run = loadJson(join(runDir, 'run.json'));
  assert.equal((run.gates as Record<string, unknown>).G1, 'pass');
  assert.equal(phaseStatus(runDir, 'A1'), 'pending');

  const id = openReview(runDir, { stage: 'requirement' }).review.review_id;
  assert.equal(phaseStatus(runDir, 'A1'), 'awaiting_review');

  submitReview(runDir, id);
  const again = await runCli([
    'check-gate',
    '--gate',
    'G1',
    '--run-dir',
    runDir,
  ]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(phaseStatus(runDir, 'A1'), 'passed');
});

test('disabled HITL keeps the old passed behavior', async (t) => {
  const runDir = await makeRun(t, false);
  writeRequirementArtifacts(runDir);
  const gate = await runCli([
    'check-gate',
    '--gate',
    'G1',
    '--run-dir',
    runDir,
  ]);
  assert.equal(gate.status, 0, gate.stderr);
  assert.equal(phaseStatus(runDir, 'A1'), 'passed');
});

test('a failing gate still marks the phase failed', async (t) => {
  const runDir = await makeRun(t, true);
  const gate = await runCli([
    'check-gate',
    '--gate',
    'G1',
    '--run-dir',
    runDir,
  ]);
  assert.equal(gate.status, 1);
  assert.equal(phaseStatus(runDir, 'A1'), 'failed');
});
