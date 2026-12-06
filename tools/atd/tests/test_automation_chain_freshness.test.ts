/**
 * R-018：增量门禁链新鲜度。
 *
 * E-C-G5 不能只看 `gates/E-C-G1..G4.json` 的 `status === 'pass'`：每个前置
 * 门禁还必须把它消费的归一化输入（变更集、增量计划、清单、基线、代码哈希）
 * 绑定为 `input_hash`，E-C-G5 重算并比对。输入漂移后陈旧 pass 必须作废。
 */
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  automationChangeGateInputHash,
  checkAutomationChangeGate,
} from '../automation_change_gate.js';
import { syncAutomationCode } from '../code_sync.js';
import { loadJson, writeJsonAtomic } from '../common.js';
import { buildIncrementalRun } from './automation_change_helpers.js';

type Dict = Record<string, unknown>;

const CHAIN_GATES = ['E-C-G1', 'E-C-G2', 'E-C-G3', 'E-C-G4'] as const;

function readGate(runDir: string, gate: string): Dict {
  return loadJson(join(runDir, 'gates', `${gate}.json`));
}

test('E-C-G5 passes when every chain gate binds a matching input hash', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  // 前置门禁必须落盘可复核的输入哈希，而不是只有 status。
  for (const gate of CHAIN_GATES) {
    const stored = readGate(run.runDir, gate);
    assert.equal(stored['status'], 'pass', `fixture ${gate} must pass`);
    assert.equal(
      typeof stored['input_hash'],
      'string',
      `${gate} must record input_hash`,
    );
    assert.notEqual(String(stored['input_hash']).trim(), '');
  }

  const result = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'pass', result.blockers.join('; '));
  assert.equal(typeof result.input_hash, 'string');
});

test('E-C-G5 rejects a stale E-C-G2 gate after a preserved file changes', async (t) => {
  const { run, baseline, preservedPaths } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });
  const preserved = preservedPaths.find((path) => path !== 'conftest.py');
  assert.ok(preserved, 'fixture must keep at least one preserved code file');

  // 通过门禁链之后修改 preserved 文件并重新同步清单：E-C-G2 的输入已漂移。
  appendFileSync(
    join(run.codeRoot, preserved),
    '\n# drift after gate chain\n',
    'utf8',
  );
  syncAutomationCode({ runDir: run.runDir });

  const result = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes('stale_gate: E-C-G2'),
    result.blockers.join('; '),
  );
});

test('E-C-G5 rejects a stale chain after the change set is rewritten', async (t) => {
  const { run, baseline } = await buildIncrementalRun(t, {
    execute: true,
    review: true,
  });

  // 不改代码，只改变更集：E-C-G1/E-C-G3/E-C-G4 消费的输入都已变化。
  const changeSetPath = join(
    run.runDir,
    'artifacts',
    'automation-change-set.json',
  );
  const changeSet = loadJson(changeSetPath);
  changeSet['review_note'] = 'rewritten after gate chain';
  writeJsonAtomic(changeSetPath, changeSet);

  const result = checkAutomationChangeGate('E-C-G5', {
    runDir: run.runDir,
    baselineDir: baseline,
  });
  assert.equal(result.status, 'fail');
  assert.ok(
    result.blockers.includes('stale_gate: E-C-G1'),
    result.blockers.join('; '),
  );
  assert.ok(
    result.blockers.includes('stale_gate: E-C-G4'),
    result.blockers.join('; '),
  );
});

test('E-C-G1 freshness ignores lifecycle status advancement and affected-code edits', async (t) => {
  // 真实工作流里 E-C-G1 在增量 scaffold/执行之前运行；之后清单状态推进会
  // 改写 status/content_hash，受影响代码也会被填充。这些都不属于 E-C-G1
  // 的证明范围，不能把它的 input_hash 判成过期。
  const { run, baseline } = await buildIncrementalRun(t);
  const options = { runDir: run.runDir, baselineDir: baseline };
  const before = checkAutomationChangeGate('E-C-G1', options);
  assert.equal(before.status, 'pass', before.blockers.join('; '));

  // 1. 模拟执行/校验推进清单生命周期状态（只改派生字段）。
  const manifestPath = join(run.runDir, 'artifacts', 'code-manifest.json');
  const manifest = loadJson(manifestPath);
  for (const artifact of Array.isArray(manifest['artifacts'])
    ? (manifest['artifacts'] as Dict[])
    : []) {
    artifact['status'] = 'verified';
  }
  writeJsonAtomic(manifestPath, manifest);
  assert.equal(
    automationChangeGateInputHash('E-C-G1', options).hash,
    before.input_hash,
  );

  // 2. 修改受影响代码并重新同步：E-C-G1 只证明未受影响字节未变。
  const changeSet = loadJson(
    join(run.runDir, 'artifacts', 'automation-change-set.json'),
  );
  const affectedPath = (changeSet['code'] as Dict)['affected'] as string[];
  assert.ok(affectedPath.length > 0, 'fixture must have affected code');
  const changed = affectedPath[0];
  appendFileSync(join(run.codeRoot, changed), '\n# affected edit\n', 'utf8');
  syncAutomationCode({ runDir: run.runDir });
  assert.equal(
    automationChangeGateInputHash('E-C-G1', options).hash,
    before.input_hash,
  );
});

