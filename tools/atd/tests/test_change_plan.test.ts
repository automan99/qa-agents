import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { buildChangePlan } from '../change_plan.js';
import { runCli, tempDir } from './helpers.js';

test('groups cases and points by module', () => {
  const impact = {
    affected_assets: [
      { asset_id: 'TC-1', impact_level: 'HIGH' },
      { asset_id: 'TC-2', impact_level: 'MEDIUM' },
      { asset_id: 'TP-1', impact_level: 'HIGH' },
    ],
  };
  const artifacts = {
    test_case_ir: {
      test_cases: [
        { case_id: 'TC-1', module: 'order' },
        { case_id: 'TC-2', module: 'payment' },
      ],
    },
    test_point_ir: {
      test_points: [{ id: 'TP-1', module: 'order' }],
    },
  };
  const plan = buildChangePlan(impact, artifacts);
  assert.deepEqual(plan['modules']['order']['case_ids'], ['TC-1']);
  assert.deepEqual(plan['modules']['order']['test_point_ids'], ['TP-1']);
  assert.equal(plan['modules']['order']['max_impact_level'], 'HIGH');
  assert.deepEqual(plan['modules']['payment']['case_ids'], ['TC-2']);
});

test('CLI writes change plan', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'artifacts', 'impact-ir.json'),
    JSON.stringify({
      affected_assets: [{ asset_id: 'TC-1', impact_level: 'HIGH' }],
    }),
    'utf8',
  );
  writeFileSync(
    join(run, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      test_cases: [{ case_id: 'TC-1', module: 'order' }],
    }),
    'utf8',
  );
  const out = join(run, 'artifacts', 'change-plan.json');
  const result = await runCli([
    'change-plan',
    '--run-dir',
    run,
    '--impact',
    join(run, 'artifacts', 'impact-ir.json'),
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(plan['modules']['order']['case_ids'], ['TC-1']);
});
