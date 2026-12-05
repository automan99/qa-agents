import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

function command(name: string): string {
  return readFileSync(
    repoPath('packaging', 'claude-code', 'commands', name),
    'utf8',
  );
}

test('design command wires HITL at G1-G4 and not G5', () => {
  const text = command('design.md');
  for (const stage of ['requirement', 'strategy', 'test_points', 'cases']) {
    assert.ok(text.includes('open-review') && text.includes(`--stage ${stage}`), stage);
  }
  assert.ok(text.includes('reopen-review'));
  assert.ok(text.includes('get-review'));
  assert.ok(!/open-review[\s\S]{0,200}G5/.test(text));
});

test('change command wires only C2 and C6 reviews', () => {
  const text = command('change.md');
  assert.ok(text.includes('--stage requirement') && text.includes('--phase C2'));
  assert.ok(text.includes('--stage cases') && text.includes('--phase C6'));
  assert.ok(!text.includes('--stage test_points'));
  assert.ok(!text.includes('--stage strategy'));
  assert.ok(text.includes('reopen-review'));
});
