import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

test('design command instruments phases and modules', () => {
  const text = readFileSync(
    repoPath('packaging/claude-code/commands/design.md'),
    'utf8',
  );
  for (const needle of [
    '--status running',
    '--agent requirement-analyzer',
    'update-module',
    '--module',
    'ask-decision',
  ]) {
    assert.ok(text.includes(needle), needle);
  }
});

test('change command instruments phases and modules', () => {
  const text = readFileSync(
    repoPath('packaging/claude-code/commands/change.md'),
    'utf8',
  );
  for (const needle of [
    '--status running',
    '--agent incremental-designer',
    'update-module',
  ]) {
    assert.ok(text.includes(needle), needle);
  }
});
