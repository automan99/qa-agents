import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-points-'));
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
    join(runDir, 'artifacts', 'test-point-ir.json'),
    JSON.stringify({
      artifact_type: 'test_point_ir',
      test_points: [
        {
          id: 'TP-1',
          title: 'timeout',
          module: 'order',
          category: 'state',
          priority: 'P0',
          risk_level: 'HIGH',
          status: 'active',
          requirement_ids: ['REQ-1'],
          rule_ids: ['QA-COV-001'],
          design_methods: ['state-transition'],
          coverage_dimensions: ['state_transition'],
          interface_refs: [{ operation_id: 'cancelOrder' }],
          expected_summary: 'cancelled',
          source_refs: [],
        },
        {
          id: 'TP-2',
          title: 'legacy',
          module: 'order',
          category: 'positive',
          status: 'active',
          requirement_ids: ['REQ-2'],
          source_refs: [],
        },
      ],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'test-case-ir.json'),
    JSON.stringify({
      artifact_type: 'test_case_ir',
      test_cases: [
        {
          case_id: 'TC-1',
          title: 'timeout case',
          module: 'order',
          priority: 'P1',
          test_type: 'boundary',
          design_method: 'state-transition',
          preconditions: ['order pending'],
          test_data: [{ minutes: 16 }],
          steps: ['wait'],
          expected_results: ['cancelled'],
          coverage_dimensions: ['state_transition'],
          interface_refs: [{ operation_id: 'cancelOrder' }],
          requirement_ids: ['REQ-1'],
          test_point_ids: ['TP-1'],
          version: 1,
          change_status: 'NEW',
          status: 'draft',
        },
      ],
    }),
  );
  return root;
}

test('maps test points including legacy defaults', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/views/test-points',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const items = response.json().items;
  assert.equal(items[0].priority, 'P0');
  assert.equal(items[0].riskLevel, 'HIGH');
  assert.deepEqual(items[0].requirementIds, ['REQ-1']);
  assert.deepEqual(items[0].designMethods, ['state-transition']);
  assert.deepEqual(items[0].interfaceRefs, [{ operation_id: 'cancelOrder' }]);
  assert.equal(items[0].expectedSummary, 'cancelled');
  assert.deepEqual(items[1].coverageDimensions, []);
  assert.deepEqual(items[1].interfaceRefs, []);
  assert.equal(items[1].priority, undefined);
  await app.close();
});

test('maps test cases', async () => {
  const root = await fixture();
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/views/test-cases',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const item = response.json().items[0];
  assert.equal(item.caseId, 'TC-1');
  assert.equal(item.priority, 'P1');
  assert.deepEqual(item.expectedResults, ['cancelled']);
  assert.deepEqual(item.coverageDimensions, ['state_transition']);
  assert.deepEqual(item.testPointIds, ['TP-1']);
  await app.close();
});
