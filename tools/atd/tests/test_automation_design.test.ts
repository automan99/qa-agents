import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  checkAutomationDesignGate,
  deriveAutomationDesign,
} from '../automation_design.js';
import { validateArtifact } from '../validate.js';
import { readJson, repoPath, tempDir } from './helpers.js';

const FIXTURES = repoPath('tools', 'atd', 'tests', 'fixtures', 'automation', 'design');
const SCHEMAS = repoPath('schemas');

type AnyObj = Record<string, any>;

function fixture(name: string): string {
  return join(FIXTURES, name);
}

/** 建立最小 run 目录：artifacts/test-case-ir.json + 可选 interface-ir-*.json。 */
async function seedRun(
  t: { after: (fn: () => void | Promise<void>) => void },
  options: { caseIr: string; interfaces?: string[] },
): Promise<string> {
  const run = await tempDir(t);
  const artifacts = join(run.path, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await copyFile(fixture(options.caseIr), join(artifacts, 'test-case-ir.json'));
  for (const name of options.interfaces ?? []) {
    await copyFile(fixture(name), join(artifacts, name));
  }
  return run.path;
}

function capabilities(result: { design: Record<string, unknown> }): AnyObj[] {
  return result.design['capabilities'] as AnyObj[];
}

function findCapability(
  result: { design: Record<string, unknown> },
  legacyId: string,
): AnyObj {
  const found = capabilities(result).find((item) => item['legacy_id'] === legacyId);
  assert.ok(found, `缺少 legacy_id 为 ${legacyId} 的能力`);
  return found as AnyObj;
}

function findBinding(
  result: { design: Record<string, unknown> },
  caseId: string,
  section: string,
  stepIndex: number,
): AnyObj {
  const bindings = result.design['bindings'] as AnyObj[];
  const found = bindings.find(
    (item) =>
      item['case_id'] === caseId &&
      item['section'] === section &&
      item['step_index'] === stepIndex,
  );
  assert.ok(found, `缺少绑定 ${caseId}/${section}/${stepIndex}`);
  return found as AnyObj;
}

function findDisposition(
  result: { design: Record<string, unknown> },
  caseId: string,
): AnyObj {
  const dispositions = result.design['case_dispositions'] as AnyObj[];
  const found = dispositions.find((item) => item['case_id'] === caseId);
  assert.ok(found, `缺少用例处置 ${caseId}`);
  return found as AnyObj;
}

function withoutCreatedAt(value: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  delete copy['created_at'];
  return copy;
}

test('automation bindings and interface IR yield available capability', async (t) => {
  const runDir = await seedRun(t, {
    caseIr: 'case-ir-basic.json',
    interfaces: ['interface-ir-orders.json'],
  });
  const result = deriveAutomationDesign({
    runDir,
    projectId: 'PROJ-1',
    taskId: 'TASK-1',
  });

  const ops01 = findCapability(result, 'OPS-01');
  assert.equal(ops01['kind'], 'OPS');
  assert.equal(ops01['implementation_status'], 'available');
  assert.match(String(ops01['capability_id']), /^AUTO-OPS-[a-f0-9]{12}$/);
  assert.deepEqual(ops01['case_ids'], ['TC-ORDER-001']);
  assert.equal(ops01['keyword_ref'], null);
  const refs = ops01['interface_refs'] as AnyObj[];
  assert.equal(refs.length, 1);
  assert.equal(refs[0]['operation_id'], 'createOrder');
  assert.equal(refs[0]['method'], 'POST');
  assert.equal(refs[0]['path'], '/api/orders');

  const step1 = findBinding(result, 'TC-ORDER-001', 'steps', 1);
  const step2 = findBinding(result, 'TC-ORDER-001', 'steps', 2);
  assert.deepEqual(step1['capability_ids'], [ops01['capability_id']]);
  assert.equal((step2['capability_ids'] as string[]).length, 1);
  assert.notEqual(step2['capability_ids'][0], step1['capability_ids'][0]);

  const precondition = findBinding(result, 'TC-ORDER-001', 'preconditions', 1);
  const env = capabilities(result).find(
    (item) => item['legacy_id'] === 'ENV-LOGIN',
  ) as AnyObj;
  assert.equal(env['kind'], 'ENV');
  assert.deepEqual(precondition['capability_ids'], [env['capability_id']]);

  const postcondition = findBinding(result, 'TC-ORDER-001', 'postconditions', 1);
  const check = capabilities(result).find(
    (item) => item['legacy_id'] === 'CHK-01',
  ) as AnyObj;
  assert.equal(check['kind'], 'CHK');
  assert.deepEqual(postcondition['capability_ids'], [check['capability_id']]);

  assert.equal(findDisposition(result, 'TC-ORDER-001')['disposition'], 'auto');
});

test('same input yields identical capability IDs and content hashes', async (t) => {
  const runDir = await seedRun(t, {
    caseIr: 'case-ir-basic.json',
    interfaces: ['interface-ir-orders.json'],
  });
  const first = deriveAutomationDesign({ runDir, projectId: 'PROJ-1' });
  const second = deriveAutomationDesign({ runDir, projectId: 'PROJ-1' });

  const ids = capabilities(first).map((item) => item['capability_id']);
  const idsAgain = capabilities(second).map((item) => item['capability_id']);
  assert.deepEqual(idsAgain, ids);
  assert.equal(second.design['content_hash'], first.design['content_hash']);
  assert.equal(second.keywordIr['content_hash'], first.keywordIr['content_hash']);
  assert.deepEqual(
    withoutCreatedAt(second.design),
    withoutCreatedAt(first.design),
  );
});

test('case without bindings falls back to to_develop, manual and unresolved', async (t) => {
  const runDir = await seedRun(t, { caseIr: 'case-ir-no-binding.json' });
  const result = deriveAutomationDesign({ runDir, projectId: 'PROJ-1' });

  const capability = capabilities(result)[0];
  assert.equal(capability['legacy_id'], 'TC-MANUAL-001');
  assert.equal(capability['kind'], 'OPS');
  assert.equal(capability['name'], 'case TC-MANUAL-001');
  assert.equal(capability['implementation_status'], 'to_develop');
  assert.deepEqual(capability['interface_refs'], []);
  assert.equal(capability['keyword_ref'], null);
  assert.equal(capability['reason'], 'no_automation_binding');

  const disposition = findDisposition(result, 'TC-MANUAL-001');
  assert.equal(disposition['disposition'], 'manual');
  assert.equal(disposition['reason'], 'missing_automation_binding');

  const unresolved = result.design['unresolved'] as AnyObj[];
  assert.equal(unresolved.length, 1);
  assert.equal(unresolved[0]['case_id'], 'TC-MANUAL-001');
  assert.equal(unresolved[0]['reason'], 'missing_automation_binding');

  assert.deepEqual((result.keywordIr['keywords'] as unknown[]).length, 0);
});

test('keyword registry match yields available or to_wrap', async (t) => {
  const runDir = await seedRun(t, { caseIr: 'case-ir-keyword.json' });
  const result = deriveAutomationDesign({
    runDir,
    projectId: 'PROJ-1',
    keywordRegistryPath: fixture('keyword-registry.json'),
  });

  const implemented = findCapability(result, 'OPS-KW-1');
  assert.equal(implemented['keyword_ref'], 'OPS-KW-1');
  assert.equal(implemented['implementation_status'], 'available');
  assert.deepEqual(implemented['interface_refs'], []);

  const missing = findCapability(result, 'OPS-KW-2');
  assert.equal(missing['keyword_ref'], 'OPS-KW-2');
  assert.equal(missing['implementation_status'], 'to_wrap');

  const keywordIr = result.keywordIr['keywords'] as AnyObj[];
  assert.equal(keywordIr.length, 2);
  const seeded = keywordIr.find((item) => item['keyword_id'] === 'OPS-KW-1') as AnyObj;
  assert.equal(seeded['origin'], 'existing');
  assert.equal(seeded['status'], 'implemented');
  assert.deepEqual(seeded['case_ids'], ['TC-KW-001']);
});

test('E-G1 blocks high-risk unresolved cases and passes low-risk manual', async (t) => {
  const failingRun = await seedRun(t, { caseIr: 'case-ir-p0-no-binding.json' });
  deriveAutomationDesign({ runDir: failingRun, projectId: 'PROJ-1' });
  const failing = checkAutomationDesignGate(failingRun);
  assert.equal(failing.gate, 'E-G1');
  assert.equal(failing.status, 'fail');
  assert.ok(failing.blockers.some((item) => item.includes('TC-P0-001')));

  const passingRun = await seedRun(t, { caseIr: 'case-ir-no-binding.json' });
  deriveAutomationDesign({ runDir: passingRun, projectId: 'PROJ-1' });
  const passing = checkAutomationDesignGate(passingRun);
  assert.equal(passing.status, 'pass');
  assert.deepEqual(passing.blockers, []);
  assert.ok(passing.warnings.some((item) => item.includes('to_develop')));

  const design = (await readJson(
    join(passingRun, 'artifacts', 'automation-design-ir.json'),
  )) as AnyObj;
  const disposition = (design['case_dispositions'] as AnyObj[])[0];
  assert.equal(disposition['disposition'], 'manual');
  assert.equal(disposition['reason'], 'missing_automation_binding');
});

test('generated artifacts validate against their schemas', async (t) => {
  const runDir = await seedRun(t, {
    caseIr: 'case-ir-basic.json',
    interfaces: ['interface-ir-orders.json'],
  });
  const result = deriveAutomationDesign({
    runDir,
    projectId: 'PROJ-1',
    keywordRegistryPath: fixture('keyword-registry.json'),
  });

  assert.deepEqual(
    validateArtifact(
      result.design,
      join(SCHEMAS, 'automation-design-ir.schema.json'),
      SCHEMAS,
    ),
    [],
  );
  assert.deepEqual(
    validateArtifact(
      result.keywordIr,
      join(SCHEMAS, 'keyword-ir.schema.json'),
      SCHEMAS,
    ),
    [],
  );
});

test('unknown interface refs are not fabricated', async (t) => {
  const runDir = await seedRun(t, {
    caseIr: 'case-ir-unknown-interface.json',
    interfaces: ['interface-ir-orders.json'],
  });
  const result = deriveAutomationDesign({ runDir, projectId: 'PROJ-1' });

  const capability = findCapability(result, 'OPS-404');
  assert.deepEqual(capability['interface_refs'], []);
  assert.equal(capability['keyword_ref'], null);
  assert.equal(capability['implementation_status'], 'to_develop');
});
