import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { repoPath } from './helpers.js';

const README = repoPath('README.md');
const COMMANDS = repoPath('docs', 'automation-commands.md');
const BATCH_A_COMMANDS = [
  'seal-automation-baseline',
  'publish-automation-code',
  'approve-automation-artifacts',
  'set-automation-profile',
];

test('README and command reference list batch-A commands', () => {
  const readme = readFileSync(README, 'utf8');
  const commands = readFileSync(COMMANDS, 'utf8');
  for (const command of BATCH_A_COMMANDS) {
    assert.ok(readme.includes(command), `README.md missing ${command}`);
    assert.ok(
      commands.includes(command),
      `docs/automation-commands.md missing ${command}`,
    );
  }
});

test('README no longer says pytest execution is unimplemented', () => {
  const text = readFileSync(README, 'utf8');
  assert.equal(
    /未实现.*pytest.*执行|未实现 pytest|不执行测试代码/.test(text),
    false,
  );
});

test('README links the roadmap and command reference documents E-G5 / incremental gates', () => {
  const readme = readFileSync(README, 'utf8');
  assert.ok(readme.includes('ROADMAP.md'), 'README must link ROADMAP.md');

  const commands = readFileSync(COMMANDS, 'utf8');
  for (const token of ['E-G5', 'E-C-G1', 'E-C-G5', 'check-automation-gate']) {
    assert.ok(commands.includes(token), `command reference missing ${token}`);
  }
});

test('README and command reference do not claim E-G5/publish unimplemented', () => {
  const readme = readFileSync(README, 'utf8');
  const commands = readFileSync(COMMANDS, 'utf8');
  for (const text of [readme, commands]) {
    assert.equal(
      /E-G5[^\n]{0,30}尚未实现|尚未实现[^\n]{0,30}E-G5/.test(text),
      false,
      'E-G5/publish is implemented as CLI; remove stale unimplemented claim',
    );
  }
  // 真实非目标仍保留。
  assert.ok(readme.includes('environment-profile'));
  assert.ok(commands.includes('environment-profile'));
});

test('roadmap keeps batch-A requirements in progress after the final review', () => {
  const roadmap = readFileSync(repoPath('ROADMAP.md'), 'utf8');
  for (const id of ['R-003', 'R-005', 'R-007']) {
    assert.match(
      roadmap,
      new RegExp(`\\| ${id} \\|[^\\n]*\\| 进行中 \\|`),
      `${id} must stay 进行中 until batch A.1 lands`,
    );
  }
  // 决策日志必须记录“实现已提交、最终评审不可合并、由 A.1 关闭”。
  assert.ok(
    roadmap.includes('批次 A 实现已提交'),
    'roadmap missing batch-A implementation-submitted entry',
  );
  assert.ok(
    roadmap.includes('不可合并'),
    'roadmap missing final-review not-mergeable entry',
  );
});
