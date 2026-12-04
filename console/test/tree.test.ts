import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { buildTree } from '../src/viewModels/tree.js';
import { TOKEN } from './helpers.js';

function req(
  id: string,
  feature?: string,
  layer?: string,
  subFeature?: string,
): Record<string, unknown> {
  return {
    id,
    title: 'Title',
    ...(feature ? { feature_ref: feature } : {}),
    ...(layer ? { layer } : {}),
    ...(subFeature ? { sub_feature_ref: subFeature } : {}),
  };
}

function point(
  id: string,
  requirementIds: string[],
  risk: string,
  module = 'order',
): Record<string, unknown> {
  return {
    id,
    title: id,
    module,
    risk_level: risk,
    requirement_ids: requirementIds,
  };
}

test('builds a full feature/layer/sub-feature/requirement path', () => {
  const roots = buildTree(
    [req('REQ-1', '订单', '系统', '超时取消')],
    [point('TP-2', ['REQ-1'], 'HIGH'), point('TP-1', ['REQ-1'], 'MEDIUM')],
    { type: 'test_points' },
  );
  assert.equal(roots.length, 1);
  assert.equal(roots[0].kind, 'feature');
  assert.equal(roots[0].label, '订单');
  assert.equal(roots[0].count, 2);
  assert.equal(roots[0].riskLevel, 'HIGH');
  const layer = roots[0].children[0];
  assert.equal(layer.label, '系统');
  const sub = layer.children[0];
  assert.equal(sub.kind, 'sub_feature');
  assert.equal(sub.label, '超时取消');
  const requirement = sub.children[0];
  assert.equal(requirement.kind, 'requirement');
  assert.equal(requirement.label, 'REQ-1 Title');
  assert.deepEqual(
    requirement.leaves.map((leaf) => leaf.id),
    ['TP-1', 'TP-2'],
  );
});

test('small requirement sits directly under the layer', () => {
  const roots = buildTree(
    [req('REQ-2', '订单', '系统')],
    [point('TP-3', ['REQ-2'], 'LOW')],
    { type: 'test_points' },
  );
  const layer = roots[0].children[0];
  assert.equal(layer.children.length, 1);
  assert.equal(layer.children[0].kind, 'requirement');
  assert.equal(layer.children[0].label, 'REQ-2 Title');
});

test('legacy data falls back to module and 未分层', () => {
  const roots = buildTree(
    [req('REQ-3')],
    [point('TP-4', ['REQ-3'], 'LOW', 'order')],
    { type: 'test_points' },
  );
  assert.equal(roots[0].label, 'order');
  assert.equal(roots[0].children[0].label, '未分层');
  assert.equal(roots[0].children[0].children[0].label, 'REQ-3 Title');
});

test('multi-requirement leaf attaches only under its first known requirement', () => {
  const roots = buildTree(
    [req('REQ-1', '订单', '系统'), req('REQ-2', '订单', '系统')],
    [
      point('TP-5', ['REQ-1', 'REQ-2'], 'LOW'),
      point('TP-6', ['REQ-2'], 'LOW'),
    ],
    { type: 'test_points' },
  );
  const layer = roots[0].children[0];
  const byLabel = new Map(layer.children.map((node) => [node.label, node]));
  assert.deepEqual(
    byLabel.get('REQ-1 Title')?.leaves.map((leaf) => leaf.id),
    ['TP-5'],
  );
  assert.deepEqual(
    byLabel.get('REQ-2 Title')?.leaves.map((leaf) => leaf.id),
    ['TP-6'],
  );
  assert.equal(roots[0].count, 2);
});

test('ordering is deterministic and risk is the max', () => {
  const roots = buildTree(
    [req('REQ-1', 'A', '系统'), req('REQ-2', 'B', '系统')],
    [
      point('TP-9', ['REQ-2'], 'CRITICAL'),
      point('TP-8', ['REQ-1'], 'LOW'),
    ],
    { type: 'test_points' },
  );
  assert.deepEqual(
    roots.map((root) => root.label),
    ['B', 'A'],
  );
  assert.equal(roots[0].riskLevel, 'CRITICAL');
  assert.equal(roots[1].riskLevel, 'LOW');
});

test('tree route reads the project structure config', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-tree-'));
  const projectDir = join(root, 'projects', 'P1');
  const runDir = join(projectDir, 'runs', 'RUN-1');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  await mkdir(join(projectDir, 'console'), { recursive: true });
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
      requirements: [req('REQ-1', '订单', '子系统')],
    }),
  );
  await writeFile(
    join(runDir, 'artifacts', 'test-point-ir.json'),
    JSON.stringify({
      artifact_type: 'test_point_ir',
      test_points: [point('TP-1', ['REQ-1'], 'MEDIUM')],
    }),
  );
  await writeFile(
    join(projectDir, 'console', 'structure.json'),
    JSON.stringify({ layers: ['子系统', '系统'] }),
  );
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  const auth = { 'x-atd-token': TOKEN };
  const response = await app.inject({
    url: '/api/runs/P1/RUN-1/tree?type=test_points',
    headers: auth,
  });
  assert.equal(response.statusCode, 200);
  const roots = response.json().roots;
  assert.equal(roots[0].children[0].label, '子系统');
  const bad = await app.inject({
    url: '/api/runs/P1/RUN-1/tree?type=nope',
    headers: auth,
  });
  assert.equal(bad.statusCode, 400);
  await app.close();
});
