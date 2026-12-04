import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<{ root: string; runDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-views-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      dag: 'first-design',
      state: 'running',
      created_at: '2026-12-04T10:00:00Z',
      phases: {},
      gates: {},
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({
      artifact_type: 'requirement_ir',
      requirements: [
        {
          id: 'REQ-1',
          title: 'amount',
          description: 'min amount',
          type: 'functional',
          priority: 'P0',
          status: 'active',
          trust_level: 'explicit_requirement',
          confidence: 1,
          source_refs: [],
          ambiguities: [],
        },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'strategy-ir.json'),
    JSON.stringify({
      artifact_type: 'strategy_ir',
      strategy_id: 'STR-1',
      risk_level: 'HIGH',
      objectives: ['verify'],
      scope: { in_scope: ['order'] },
      test_dimensions: ['functional'],
      methods: [
        {
          name: 'boundary-value',
          rationale: 'numeric',
          risks_covered: ['REQ-1'],
        },
      ],
      coverage_targets: { requirements: '100%' },
      key_scenarios: ['199.99'],
      inapplicable_methods: [],
      pending_items: [],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'traceability.json'),
    JSON.stringify({
      edges: [{ from: 'REQ-1', to: 'TP-1', relation: 'COVERED_BY' }],
      uncovered_requirements: [],
    }),
  );
  return { root, runDir };
}

test('requirement and strategy views map fields', async () => {
  const { root } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  const req = await app.inject({
    url: '/api/runs/P1/RUN-1/views/requirements',
    headers: auth,
  });
  assert.equal(req.statusCode, 200);
  const item = req.json().items[0];
  assert.equal(item.id, 'REQ-1');
  assert.equal(item.trustLevel, 'explicit_requirement');
  assert.deepEqual(item.coveredTestPointIds, ['TP-1']);
  assert.equal(item.uncovered, false);

  const strategy = await app.inject({
    url: '/api/runs/P1/RUN-1/views/strategy',
    headers: auth,
  });
  assert.equal(strategy.statusCode, 200);
  assert.equal(strategy.json().strategy.strategyId, 'STR-1');
  assert.equal(strategy.json().strategy.riskLevel, 'HIGH');
  assert.equal(strategy.json().strategy.methods[0].name, 'boundary-value');
  await app.close();
});

test('missing and malformed artifacts are reported', async () => {
  const { root, runDir } = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };

  await unlink(join(runDir, 'artifacts', 'strategy-ir.json'));
  const missing = await app.inject({
    url: '/api/runs/P1/RUN-1/views/strategy',
    headers: auth,
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, 'artifact_not_found');

  await writeFile(
    join(runDir, 'artifacts', 'requirement-ir.json'),
    JSON.stringify({ artifact_type: 'requirement_ir', requirements: 'bad' }),
  );
  const invalid = await app.inject({
    url: '/api/runs/P1/RUN-1/views/requirements',
    headers: auth,
  });
  assert.equal(invalid.statusCode, 422);
  assert.equal(invalid.json().error, 'invalid_artifact');
  await app.close();
});
