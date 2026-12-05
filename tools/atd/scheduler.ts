/** DAG 加载与有界并行计划。 */
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

import { isDict } from './common.js';

type JsonObject = Record<string, unknown>;

export function loadDag(path: string): JsonObject {
  const data: unknown = parseYaml(readFileSync(path, 'utf8'));
  if (!isDict(data) || !Array.isArray(data['nodes'])) {
    throw new Error(`DAG 无效：${path}`);
  }
  return data;
}

export function readyNodes(dag: JsonObject, completedInput: Iterable<string>): JsonObject[] {
  const completed = new Set(completedInput);
  const ready: JsonObject[] = [];
  const nodes = Array.isArray(dag['nodes']) ? dag['nodes'] : [];
  for (const node of nodes) {
    if (!isDict(node)) continue;
    const nodeId = node['id'];
    if (!nodeId || completed.has(String(nodeId))) continue;
    const dependsRaw = node['depends_on'] ?? [];
    const dependsOn = Array.isArray(dependsRaw) ? dependsRaw : [];
    if (dependsOn.every((dependency) => completed.has(String(dependency)))) {
      ready.push(node);
    }
  }
  return ready;
}

export function buildPlan(
  dag: JsonObject,
  completedInput: Iterable<string>,
  maxParallel = 4,
  moduleGroups?: Record<string, string[]> | null,
): JsonObject {
  if (maxParallel < 1) {
    throw new Error('max_parallel 必须大于等于 1');
  }
  const completed = new Set(completedInput);
  const ready = readyNodes(dag, completed);
  const expanded: JsonObject[] = [];
  for (const node of ready) {
    if (
      node['fan_out'] === 'by_module' &&
      moduleGroups &&
      Object.keys(moduleGroups).length > 0
    ) {
      for (const module of Object.keys(moduleGroups).sort()) {
        const item: JsonObject = { ...node };
        item['id'] = `${String(node['id'])}:${module}`;
        item['parent'] = node['id'];
        item['module'] = module;
        expanded.push(item);
      }
    } else {
      expanded.push(node);
    }
  }

  const selected = expanded.slice(0, maxParallel);
  const deferred = expanded.slice(maxParallel).map((node) => node['id']);

  const parallelGroups: Record<string, string[]> = {};
  for (const node of selected) {
    const group = node['parallel_group'];
    if (group) {
      const key = String(group);
      if (!(key in parallelGroups)) parallelGroups[key] = [];
      parallelGroups[key].push(String(node['id']));
    }
  }

  return {
    dag_id: dag['id'] ?? null,
    completed: [...completed].sort(),
    max_parallel: maxParallel,
    ready: selected.map((node) => node['id']),
    parallel_groups: parallelGroups,
    deferred,
  };
}
