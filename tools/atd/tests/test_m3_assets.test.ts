import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { repoPath, runScript, tempDir } from './helpers.js';

test('experience miner profile and prompt', () => {
  const profile = parseYaml(
    readFileSync(
      repoPath('runtime/profiles/experience-miner.agent.yaml'),
      'utf8',
    ),
  );
  const agent = profile['agent'];
  assert.equal(agent['id'], 'experience-miner');
  assert.ok('skills' in agent);
  const prompt = repoPath('runtime/prompts/experience-miner.md');
  assert.ok(existsSync(prompt));
  assert.ok(readFileSync(prompt, 'utf8').toLowerCase().includes('candidate'));
});

test('experience mining skill registered', () => {
  const registry = parseYaml(
    readFileSync(repoPath('skills/registry.yaml'), 'utf8'),
  );
  const ids = new Set<string>(
    registry['skills']
      .filter((skill: { status?: string }) => skill['status'] === 'active')
      .map((skill: { id: string }) => skill['id']),
  );
  assert.ok(ids.has('experience-mining'));
});

test('build renders fifteen agents', async (t) => {
  const tmp = await tempDir(t);
  const out = join(tmp.path, 'dist');
  const result = await runScript('build.mjs', [
    '--target',
    'claude-code',
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const rendered = new Set(
    readdirSync(join(out, 'claude-code', 'agents')).map((name) =>
      name.replace(/\.md$/, ''),
    ),
  );
  assert.ok(rendered.has('experience-miner'));
  assert.ok(rendered.size >= 15);
});
