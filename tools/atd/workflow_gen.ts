/** 从核心业务 DAG 生成候选 DSH 工作流（TypeScript 版）。 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import { isDict } from './common.js';

type JsonObject = Record<string, unknown>;

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function generateDshWorkflow(dag: JsonObject): JsonObject {
  const nodes: JsonObject[] = [];
  const fanoutIds: string[] = [];
  const dependedOn = new Set<string>();

  for (const node of list(dag['nodes'])) {
    if (!isDict(node)) continue;
    const nodeId = node['id'];
    if (nodeId) {
      for (const dependency of list(node['depends_on'])) {
        dependedOn.add(String(dependency));
      }
    }
    if (node['fan_out']) fanoutIds.push(String(nodeId));
    let nodeType = 'task';
    if (node['parallel_group']) nodeType = 'parallel';
    else if (node['gate_after']) nodeType = 'condition';
    nodes.push({
      id: nodeId ?? null,
      name: node['name'] ?? null,
      agent: node['agent'] ?? null,
      type: nodeType,
      depends_on: [...list(node['depends_on'])],
      gate: node['gate_after'] ?? null,
      fan_out: node['fan_out'] ?? null,
    });
  }

  const mergeId = 'MERGE-CASES';
  if (fanoutIds.length > 0) {
    nodes.push({
      id: mergeId,
      type: 'merge',
      description: '合并各模块的用例产物，并检测重复 ID。',
      depends_on: [...fanoutIds],
    });
    const fanoutSet = new Set(fanoutIds);
    for (const node of nodes) {
      if (node['id'] === mergeId) continue;
      const dependencies = list(node['depends_on']);
      if (dependencies.some((dependency) => fanoutSet.has(String(dependency)))) {
        node['depends_on'] = dependencies.map((dependency) =>
          fanoutSet.has(String(dependency)) ? mergeId : dependency,
        );
      }
    }
  }

  const leaves: unknown[] = [];
  for (const node of list(dag['nodes'])) {
    if (
      isDict(node) &&
      node['id'] &&
      !dependedOn.has(String(node['id']))
    ) {
      leaves.push(node['id']);
    }
  }

  const repairRaw = dag['repair_loop'];
  const repair = isDict(repairRaw) && Object.keys(repairRaw).length > 0
    ? repairRaw
    : {};
  nodes.push({
    id: 'REPAIR-LOOP',
    type: 'loop',
    max_rounds: repair['max_rounds'] ?? 2,
    targets: [...list(repair['targets'])],
    gate: repair['gate'] ?? null,
    depends_on: [dag['id'] === 'first-design' ? 'A8' : 'C6'],
  });
  nodes.push({
    id: 'HUMAN-APPROVAL',
    type: 'human_approval',
    description: '确认未解决的文档冲突，并批准发布。',
    depends_on: leaves,
  });

  return {
    workflow_id: dag['id'] ?? null,
    version: dag['version'] ?? '1.0.0',
    status: 'candidate_unverified',
    nodes,
    notes: [
      '这里只是候选映射；请对照目标 DSH Workflow schema 再验证。',
      '门禁阻塞由工具平面执行；工作流条件只负责路由。',
      '在 DSH 能力验证完成之前，不要声称这个工作流可以安装。',
    ],
  };
}

export function writeDshWorkflow(dagPath: string, outputPath: string): string {
  const dag: unknown = parseYaml(readFileSync(dagPath, 'utf8'));
  if (!isDict(dag)) {
    throw new Error(`DAG 无效：${dagPath}`);
  }
  const workflow = generateDshWorkflow(dag);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    stringifyYaml(workflow, {
      sortMapEntries: false,
      aliasDuplicateObjects: false,
    }),
    'utf8',
  );
  return outputPath;
}
