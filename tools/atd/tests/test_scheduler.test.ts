import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildPlan, loadDag, readyNodes } from '../scheduler.js';
import { repoPath } from './helpers.js';

const DAG = repoPath('orchestration', 'dag', 'first-design.yaml');

test('ready after a1', () => {
  const dag = loadDag(DAG);
  const ready = readyNodes(dag, ['A1']);
  assert.deepEqual(
    ready.map((node) => node['id']),
    ['A2'],
  );
});

test('ready after a1 a2', () => {
  const dag = loadDag(DAG);
  assert.deepEqual(
    readyNodes(dag, ['A1', 'A2']).map((node) => node['id']),
    ['A3'],
  );
});

test('ready after a1 a2 a3', () => {
  const dag = loadDag(DAG);
  assert.deepEqual(
    readyNodes(dag, ['A1', 'A2', 'A3']).map((node) => node['id']),
    ['A4'],
  );
});

test('ready after a4 through a5', () => {
  const dag = loadDag(DAG);
  assert.deepEqual(
    readyNodes(dag, ['A1', 'A2', 'A3', 'A4']).map((node) => node['id']),
    ['A4.5'],
  );
});

test('ready after risk exploration is reconciliation', () => {
  const dag = loadDag(DAG);
  assert.deepEqual(
    readyNodes(dag, ['A1', 'A2', 'A3', 'A4', 'A4.5', 'A5', 'A6', 'A7']).map(
      (node) => node['id'],
    ),
    ['A5.5'],
  );
});

test('risk merge runs after reconciliation', () => {
  const dag = loadDag(DAG);
  assert.deepEqual(
    readyNodes(dag, ['A1', 'A2', 'A3', 'A4', 'A4.5', 'A5', 'A6', 'A7', 'A5.5']).map(
      (node) => node['id'],
    ),
    ['A7.5'],
  );
});

test('plan respects max parallel', () => {
  const dag = loadDag(DAG);
  const plan = buildPlan(dag, ['A1', 'A2', 'A3', 'A4', 'A4.5', 'A5'], 1);
  assert.deepEqual(plan['ready'], ['A6']);
  assert.deepEqual(plan['deferred'], ['A7']);
});

test('plan groups module fan out', () => {
  const dag = loadDag(DAG);
  const plan = buildPlan(dag, ['A1', 'A2', 'A3', 'A4', 'A4.5', 'A5'], 4);
  const groups = plan['parallel_groups'] as Record<string, string[]>;
  assert.deepEqual(groups['modules'], ['A6', 'A7']);
});

test('completed phases are not ready again', () => {
  const dag = loadDag(DAG);
  assert.deepEqual(
    readyNodes(dag, ['A1', 'A2', 'A3', 'A4', 'A4.5', 'A5', 'A6']).map(
      (node) => node['id'],
    ),
    ['A7'],
  );
});

test('plan expands module fan out and caps', () => {
  const dag = loadDag(DAG);
  const plan = buildPlan(dag, ['A1', 'A2', 'A3', 'A4', 'A4.5', 'A5'], 2, {
    inventory: ['TP-1'],
    order: ['TP-2'],
    payment: ['TP-3'],
    user: ['TP-4'],
  });
  const ready = plan['ready'] as string[];
  const deferred = plan['deferred'] as string[];
  assert.equal(ready.length, 2);
  assert.ok(ready.every((item) => item.startsWith('A6:')));
  assert.equal(deferred.length, 3);
});
