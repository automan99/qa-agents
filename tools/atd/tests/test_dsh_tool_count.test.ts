import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

const COUNT_RE = /(\d+)\s*个工具/g;
const WORKFLOW_COUNT_RE = /(\d+)\s*个工作流工具/g;

const DOCS = [
  'README.md',
  'packaging/dsh/README.md',
  'packaging/dsh/OPEN-QUESTIONS.md',
  'runtime/capabilities/dsh.json',
  'runtime/contracts/model-output-contract.md',
  'evaluation/README.md',
  'evaluation/dsh-live-verification.md',
];

const WORKFLOW_DOCS = [
  'README.md',
  'runtime/capabilities/dsh.json',
  'packaging/dsh/OPEN-QUESTIONS.md',
  'evaluation/README.md',
  'evaluation/dsh-live-verification.md',
];

function toolCount(): number {
  const script =
    "import('./lib/tools.js').then(m => " +
    'console.log(m.TOOL_SPECS.length))';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoPath('packaging', 'dsh'),
  });
  assert.equal(result.status, 0, String(result.stderr));
  return Number.parseInt(String(result.stdout).trim(), 10);
}

/** workflow-tool.js 通过 defineTool({name: 'atd_*'}) 注册工作流工具。 */
function workflowToolCount(): number {
  const text = readFileSync(
    repoPath('packaging', 'dsh', 'workflow-tool.js'),
    'utf8',
  );
  const names = [...text.matchAll(/name:\s*'(atd_[^']+)'/g)].map(
    (match) => match[1],
  );
  return new Set(names).size;
}

test('docs use the registry tool count', () => {
  const count = toolCount();
  for (const doc of DOCS) {
    const text = readFileSync(repoPath(doc), 'utf8');
    const numbers = [...text.matchAll(COUNT_RE)].map((match) =>
      Number.parseInt(match[1], 10),
    );
    assert.ok(numbers.length > 0, `${doc} must state the tool count`);
    for (const number of numbers) {
      assert.equal(
        number,
        count,
        `${doc} says ${number} tools, registry has ${count}`,
      );
    }
  }
});

test('docs use the workflow registry tool count', () => {
  const count = workflowToolCount();
  assert.equal(count, 8, 'workflow-tool.js must register 8 workflow tools');
  for (const doc of WORKFLOW_DOCS) {
    const text = readFileSync(repoPath(doc), 'utf8');
    const numbers = [...text.matchAll(WORKFLOW_COUNT_RE)].map((match) =>
      Number.parseInt(match[1], 10),
    );
    assert.ok(
      numbers.length > 0,
      `${doc} must state the workflow tool count`,
    );
    for (const number of numbers) {
      assert.equal(
        number,
        count,
        `${doc} says ${number} workflow tools, registry has ${count}`,
      );
    }
  }
});

test('registry declares the console tool', () => {
  const script =
    "import('./lib/tools.js').then(m => " +
    'console.log(JSON.stringify(m.TOOL_SPECS.map(t=>t.name))))';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoPath('packaging', 'dsh'),
  });
  assert.equal(result.status, 0, String(result.stderr));
  const names = JSON.parse(String(result.stdout)) as string[];
  assert.ok(names.includes('atd_console'));
  assert.equal(names.length, toolCount());
});

test('registry declares decision tools', () => {
  const script =
    "import('./lib/tools.js').then(m => " +
    'console.log(JSON.stringify(m.TOOL_SPECS.map(t=>t.name))))';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoPath('packaging', 'dsh'),
  });
  assert.equal(result.status, 0, String(result.stderr));
  const names = JSON.parse(String(result.stdout)) as string[];
  for (const name of [
    'atd_ask_decision',
    'atd_answer_decision',
    'atd_get_decision',
    'atd_list_decisions',
    'atd_wait_for_decisions',
    'atd_consume_decision',
    'atd_cancel_decision',
  ]) {
    assert.ok(names.includes(name), name);
  }
});
