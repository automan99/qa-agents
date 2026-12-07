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
  'set-assurance-scope',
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

test('command reference documents E-G5, approval, seal, publish and contract guard', () => {
  const commands = readFileSync(COMMANDS, 'utf8');
  for (const token of [
    'E-G5',
    'E-C-G5',
    'approve-automation-artifacts',
    'seal-automation-baseline',
    'publish-automation-code',
    '--allow-contract',
    '--assurance-scope',
    'assurance_scope',
    'assurance_open',
  ]) {
    assert.ok(commands.includes(token), `command reference missing ${token}`);
  }
  // 只否定 E-G5/publish 的过期“未实现”说法；environment-profile 是真实非目标。
  assert.equal(
    /(?:E-G5|publish-automation-code)[^\n]{0,40}(?:尚未|仍未|未)实现/.test(commands),
    false,
    'E-G5/publish is implemented as CLI; remove stale unimplemented claim',
  );
  assert.ok(commands.includes('environment-profile'));
});

test('README documents E-G5/publish as implemented plus the contract publish guard', () => {
  const readme = readFileSync(README, 'utf8');
  for (const token of [
    '--allow-contract',
    '--assurance-scope',
    'assurance_scope',
    'assurance_open',
  ]) {
    assert.ok(readme.includes(token), `README missing ${token}`);
  }
  assert.equal(
    /(?:E-G5|publish-automation-code)[^\n]{0,40}(?:尚未|仍未|未)实现/.test(readme),
    false,
    'E-G5/publish is implemented as CLI; remove stale unimplemented claim',
  );
  assert.ok(readme.includes('environment-profile'));
});

test('automation DAGs add a report-render node after the final gate', () => {
  const automationDag = readFileSync(
    repoPath('orchestration', 'dag', 'automation.yaml'),
    'utf8',
  );
  for (const token of ['E13', 'report-render', 'automation-report.md']) {
    assert.ok(
      automationDag.includes(token),
      `orchestration/dag/automation.yaml missing ${token}`,
    );
  }

  const changeDag = readFileSync(
    repoPath('orchestration', 'dag', 'automation-change.yaml'),
    'utf8',
  );
  for (const token of ['E-C7', 'report-render', 'automation-report.md']) {
    assert.ok(
      changeDag.includes(token),
      `orchestration/dag/automation-change.yaml missing ${token}`,
    );
  }
});

test('automation command docs render the report after E-G5', () => {
  for (const command of ['automate.md', 'automation-review.md']) {
    const text = readFileSync(
      repoPath('packaging', 'claude-code', 'commands', command),
      'utf8',
    );
    for (const token of [
      'render-doc --kind automation',
      'automation-report.md',
    ]) {
      assert.ok(
        text.includes(token),
        `packaging/claude-code/commands/${command} missing ${token}`,
      );
    }
  }

  const runDoc = readFileSync(
    repoPath('packaging', 'claude-code', 'commands', 'automation-run.md'),
    'utf8',
  );
  assert.ok(
    runDoc.includes('render-doc --kind automation'),
    'automation-run.md does not point at the render step',
  );
});

test('automation-change workflow renders the sealed baseline report', () => {
  const workflow = readFileSync(
    repoPath('packaging', 'dsh', 'workflows', 'automation-change.workflow.js'),
    'utf8',
  );
  for (const token of ['atd_render_doc', '--kind automation']) {
    assert.ok(
      workflow.includes(token),
      `automation-change.workflow.js missing ${token}`,
    );
  }
  assert.ok(
    workflow.includes('sealedBaseline'),
    'automation-change.workflow.js must render against the sealed baseline',
  );
});

test('command reference documents render-doc --kind automation', () => {
  const commands = readFileSync(COMMANDS, 'utf8');
  for (const token of [
    'render-doc --kind automation',
    'automation-report.md',
  ]) {
    assert.ok(
      commands.includes(token),
      `docs/automation-commands.md missing ${token}`,
    );
  }
});

function renderDocSection(): string {
  const commands = readFileSync(COMMANDS, 'utf8');
  const start = commands.indexOf('## render-doc');
  const end = commands.indexOf('## 示例', start);
  assert.ok(start >= 0 && end > start, 'render-doc section not found');
  return commands.slice(start, end);
}

test('render-doc usage and examples do not advertise --json', () => {
  const section = renderDocSection();
  for (const match of section.matchAll(/```bash\n([\s\S]*?)```/g)) {
    assert.equal(
      match[1].includes('--json'),
      false,
      'render-doc usage block must not advertise --json',
    );
  }

  const commands = readFileSync(COMMANDS, 'utf8');
  const example = commands.slice(commands.indexOf('## 示例'));
  for (const line of example.split('\n')) {
    if (line.includes('render-doc')) {
      assert.equal(
        line.includes('--json'),
        false,
        `render-doc example must not pass --json: ${line}`,
      );
    }
  }
});

test('render-doc docs describe partial output and artifact-only inputs', () => {
  const section = renderDocSection();
  assert.ok(section.includes('产物缺失'));
  assert.ok(section.includes('部分报告'));
  assert.ok(section.includes('不读取'));
  assert.equal(section.includes('缺产物或写入失败'), false);
});

test('automation workflow notes the explicit render-doc step after E-G5', () => {
  const workflow = readFileSync(
    repoPath('packaging', 'dsh', 'workflows', 'automation.workflow.js'),
    'utf8',
  );
  assert.ok(
    workflow.includes(
      'E13 自动化报告由命令文档在 E-G5 后显式调用 render-doc --kind automation 生成；本顺序工作流不自动触发。',
    ),
    'automation.workflow.js missing the E13 render-doc note',
  );
});

test('roadmap records batch A and batch A.1 as complete after the real E2E', () => {
  const roadmap = readFileSync(repoPath('ROADMAP.md'), 'utf8');
  // A.1 关闭最终评审项后，批次 A 的三条需求也应转为已完成。
  for (const id of ['R-003', 'R-005', 'R-007']) {
    assert.match(
      roadmap,
      new RegExp(`\\| ${id} \\|[^\\n]*\\| 已完成 \\|`),
      `${id} must be 已完成 after batch A.1 lands`,
    );
  }
  for (let number = 12; number <= 25; number += 1) {
    const id = `R-${String(number).padStart(3, '0')}`;
    assert.match(
      roadmap,
      new RegExp(`\\| ${id} \\|[^\\n]*\\| 已完成 \\|`),
      `${id} must be 已完成 after batch A.1 lands`,
    );
  }
  // 决策日志必须保留历史：实现已提交、最终评审不可合并、由 A.1 关闭。
  assert.ok(
    roadmap.includes('批次 A 实现已提交'),
    'roadmap missing batch-A implementation-submitted entry',
  );
  assert.ok(
    roadmap.includes('不可合并'),
    'roadmap missing final-review not-mergeable entry',
  );
  assert.match(
    roadmap,
    /批次 A\.1[^\n]{0,40}完成/,
    'roadmap missing batch A.1 completion entry',
  );
});
