import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { loadVersions } from '../versions.js';
import { repoPath } from './helpers.js';

test('dsh capabilities reflect official contract', () => {
  const caps = JSON.parse(
    readFileSync(repoPath('runtime/capabilities/dsh.json'), 'utf8'),
  );
  const statuses = new Set<string>(
    Object.values(caps['capabilities']).map(
      (value) => (value as { status: string }).status,
    ),
  );
  for (const status of statuses) {
    assert.ok(
      ['native', 'adapted', 'emulated', 'unverified'].includes(status),
      status,
    );
  }
  assert.equal(caps['capabilities']['tool_provider']['status'], 'native');
  assert.equal(caps['capabilities']['skill_registry']['status'], 'native');
  assert.equal(caps['adapter']['bundle'], 'dsh-atd-test-design');
  assert.equal(caps['adapter']['version'], loadVersions()['adapter_dsh']);
  assert.ok(caps['host_version'].includes('0.2.2-rc.5'));
});

test('open questions present', () => {
  const text = readFileSync(
    repoPath('packaging/dsh/OPEN-QUESTIONS.md'),
    'utf8',
  );
  assert.ok(text.includes('Cordis'));
  assert.ok(text.includes('Workflow'));
});
