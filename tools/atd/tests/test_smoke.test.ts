import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { repoPath } from './helpers.js';

test('fixture and versions exist', () => {
  assert.ok(existsSync(repoPath('conformance/fixtures/FX-001/prd.md')));
  const invariants = JSON.parse(
    readFileSync(repoPath('conformance/expected/invariants.json'), 'utf8'),
  );
  assert.ok('required_artifacts' in invariants);
  assert.ok(existsSync(repoPath('versions.lock')));
});
