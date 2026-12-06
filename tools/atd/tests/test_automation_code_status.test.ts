/**
 * Task 5：assurance 代码状态推进与 scaffold stub 禁入。
 *
 * 修复前 `validateCode` 只写校验报告、`recordExecution` 只写执行报告，
 * code-manifest 的 status 永远停在 scaffolded/generated；P3 stub 因此能
 * 通过 E-G2/E-G3/E-G4，最终让 E-G5 封存一个只有 stub 的 assurance 基线。
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { checkAutomationPublishGate } from '../automation_publish_gate.js';
import {
  automationReviewInputHash,
  checkAutomationReviewGate,
} from '../automation_review.js';
import { isStubSource, validateCode } from '../code_validate.js';
import { manifestContentHash, syncAutomationCode } from '../code_sync.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { recordExecution } from '../execution_record.js';
import type { RawExecutionResult } from '../execution_types.js';
import { computeContentHash } from '../lifecycle.js';
import { buildDeliveryRun } from './automation_delivery_helpers.js';

type Dict = Record<string, unknown>;

const FIXED_TIME = '2026-12-05T00:00:00Z';

interface PlanItem {
  case_id: string;
  code_artifact: string;
}

function planItems(runDir: string): PlanItem[] {
  const plan = loadJson(join(runDir, 'artifacts', 'automation-plan-ir.json'));
  const items = Array.isArray(plan['items']) ? plan['items'] : [];
  return items
    .filter(
      (item): item is Dict =>
        typeof item === 'object' && item !== null,
    )
    .map((item) => ({
      case_id: String(item['case_id'] ?? ''),
      code_artifact: String(item['code_artifact'] ?? ''),
    }));
}

function manifestArtifacts(runDir: string): Dict[] {
  const manifest = loadJson(join(runDir, 'artifacts', 'code-manifest.json'));
  return Array.isArray(manifest['artifacts'])
    ? (manifest['artifacts'] as unknown[]).filter(
        (entry): entry is Dict => typeof entry === 'object' && entry !== null,
      )
    : [];
}

function manifestArtifact(runDir: string, artifactPath: string): Dict {
  const entry = manifestArtifacts(runDir).find(
    (artifact) => artifact['path'] === artifactPath,
  );
  assert.ok(entry, `manifest 缺少 ${artifactPath}`);
  return entry;
}

function codeFile(codeRoot: string, artifactPath: string): string {
  return join(codeRoot, ...artifactPath.split('/'));
}

/** 与脚手架一致的 stub：有 @case 和理由，静态校验可以通过。 */
function stubSource(caseId: string): string {
  const functionName = `test_${caseId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')}`;
  return [
    'from __future__ import annotations',
    '',
    'import pytest',
    '',
    'from conftest import case',
    '',
    '',
    `@case(case_id=${JSON.stringify(caseId)})`,
    `def ${functionName}():`,
    '    """stub baseline"""',
    '    pytest.skip("stub: not implemented")',
    '',
  ].join('\n');
}

function passedRaw(items: PlanItem[]): RawExecutionResult {
  return {
    provider: 'pytest-local',
    provider_version: 'recorded-fixture-1.0.0',
    engine: 'pytest',
    engine_version: '8.0.0-recorded',
    started_at: FIXED_TIME,
    finished_at: FIXED_TIME,
    results: items.map((item) => ({
      case_id: item.case_id,
      code_artifact: item.code_artifact,
      status: 'passed',
      duration_ms: 1,
      failure_category: null,
      skip_reason: null,
      message: null,
      evidence: [],
      retry_of: null,
    })),
    artifacts: [],
    metadata: { recorded_fixture: true },
  };
}

/** 产物变化后把评审报告重新绑定到当前输入哈希。 */
function rebindReviewHash(runDir: string): string {
  const input = automationReviewInputHash(runDir);
  assert.ok(input.hash, `评审输入缺失：${input.missing.join(', ')}`);
  const reviewPath = join(runDir, 'artifacts', 'automation-review-report.json');
  const review = loadJson(reviewPath);
  review['input_manifest_hash'] = input.hash;
  review['content_hash'] = computeContentHash(review);
  writeJsonAtomic(reviewPath, review);
  return input.hash;
}

test('E-G5 assurance blocks a P3 stub baseline', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'pytest-local',
    priority: 'P3',
  });

  // 把已填充的用例回退成 stub：P3 不会触发 E-G2 高风险阻断。
  const [item] = planItems(run.runDir);
  assert.ok(item, '计划应至少包含一个用例');
  const target = codeFile(run.codeRoot, item.code_artifact);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, stubSource(item.case_id), 'utf8');
  syncAutomationCode({ runDir: run.runDir });
  const validated = validateCode({ runDir: run.runDir });
  assert.equal(validated.status, 'pass', validated.blockers.join('; '));
  // stub 甚至被写成了 validated —— 这正是 E-G5 必须自己检查内容的原因。
  assert.equal(manifestArtifact(run.runDir, item.code_artifact)['status'], 'validated');

  const result = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.some((blocker) => blocker.includes('stub')),
    result.blockers.join('; '),
  );
  assert.equal(result.assurance_scope, 'assurance');
});

test('validate and execution advance code statuses', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'pytest-local',
  });
  const items = planItems(run.runDir);
  assert.ok(items.length > 0);

  // 改一行内容并重新同步：哈希变化后状态回到 generated。
  const [first] = items;
  const target = codeFile(run.codeRoot, first.code_artifact);
  const source = await readFile(target, 'utf8');
  await writeFile(target, `${source}\n# status transition probe\n`, 'utf8');
  syncAutomationCode({ runDir: run.runDir });
  assert.equal(
    manifestArtifact(run.runDir, first.code_artifact)['status'],
    'generated',
  );

  const beforeHash = manifestArtifact(run.runDir, first.code_artifact)[
    'content_hash'
  ];
  const validated = validateCode({ runDir: run.runDir });
  assert.equal(validated.status, 'pass', validated.blockers.join('; '));
  const afterValidate = manifestArtifact(run.runDir, first.code_artifact);
  assert.equal(afterValidate['status'], 'validated');
  // 只改状态，不重写代码文件哈希。
  assert.equal(afterValidate['content_hash'], beforeHash);

  recordExecution({ runDir: run.runDir, raw: passedRaw(items) });
  const afterExecution = manifestArtifact(run.runDir, first.code_artifact);
  assert.equal(afterExecution['status'], 'verified');
  assert.equal(afterExecution['content_hash'], beforeHash);
});

test('contract scope keeps an explicit stub exception with assurance_open', async (t) => {
  const run = await buildDeliveryRun(t, { assuranceScope: 'contract' });
  const [item] = planItems(run.runDir);
  assert.ok(item);
  const source = await readFile(codeFile(run.codeRoot, item.code_artifact), 'utf8');
  assert.ok(isStubSource(source), 'contract 夹具应保留 scaffold stub');

  const result = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(result.assurance_scope, 'contract');
  assert.equal(result.assurance_open, true);
  assert.ok(
    result.warnings.includes('contract_scope_code_status_exception'),
    result.warnings.join('; '),
  );
});

test('E-G4 and E-G5 are idempotent and keep the review input hash stable', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'pytest-local',
  });
  const manifestPath = join(run.runDir, 'artifacts', 'code-manifest.json');

  // 构造「评审时 conftest.py 尚未 validated」的状态：门禁若在校验后顺手
  // 推进状态，就会在 input_manifest_hash 绑定之后改动清单哈希。
  const manifest = loadJson(manifestPath);
  const artifacts = manifestArtifacts(run.runDir);
  for (const artifact of artifacts) {
    if (artifact['path'] === 'conftest.py') artifact['status'] = 'generated';
  }
  manifest['artifacts'] = artifacts;
  manifest['content_hash'] = manifestContentHash(manifest);
  writeJsonAtomic(manifestPath, manifest);
  const boundHash = rebindReviewHash(run.runDir);

  const firstReview = checkAutomationReviewGate(run.runDir);
  assert.equal(firstReview.status, 'pass', firstReview.blockers.join('; '));
  // 门禁只读：状态与清单自哈希都不应变。
  const afterFirst = loadJson(manifestPath);
  assert.equal(afterFirst['content_hash'], manifest['content_hash']);
  assert.equal(
    (afterFirst['artifacts'] as Dict[]).find(
      (artifact) => artifact['path'] === 'conftest.py',
    )?.['status'],
    'generated',
  );
  assert.equal(automationReviewInputHash(run.runDir).hash, boundHash);

  const secondReview = checkAutomationReviewGate(run.runDir);
  assert.equal(secondReview.status, 'pass', secondReview.blockers.join('; '));

  const eg5First = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  const eg5Second = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.deepEqual(eg5Second.blockers, eg5First.blockers);
  assert.ok(
    eg5First.blockers.includes('code_not_validated: conftest.py status=generated'),
    eg5First.blockers.join('; '),
  );
  // E-G5 复算同样不得改写清单，重复运行后评审哈希保持不变。
  assert.equal(automationReviewInputHash(run.runDir).hash, boundHash);
});

test('E-G5 blocks a planned file omitted from the code manifest', async (t) => {
  const run = await buildDeliveryRun(t, {
    assuranceScope: 'assurance',
    provider: 'pytest-local',
    priority: 'P3',
  });
  const [item] = planItems(run.runDir);
  assert.ok(item);

  // 计划项仍是 stub，且从 code-manifest 中删掉它的登记。
  await writeFile(
    codeFile(run.codeRoot, item.code_artifact),
    stubSource(item.case_id),
    'utf8',
  );
  syncAutomationCode({ runDir: run.runDir });
  validateCode({ runDir: run.runDir });
  const manifestPath = join(run.runDir, 'artifacts', 'code-manifest.json');
  const manifest = loadJson(manifestPath);
  manifest['artifacts'] = manifestArtifacts(run.runDir).filter(
    (artifact) => artifact['path'] !== item.code_artifact,
  );
  manifest['content_hash'] = manifestContentHash(manifest);
  writeJsonAtomic(manifestPath, manifest);
  rebindReviewHash(run.runDir);

  const result = checkAutomationPublishGate({
    runDir: run.runDir,
    gate: 'E-G5',
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes(`code_missing_from_manifest: ${item.code_artifact}`),
    result.blockers.join('; '),
  );
  assert.ok(
    result.blockers.includes(`code_stub: ${item.code_artifact}`),
    result.blockers.join('; '),
  );
});
