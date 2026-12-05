/** 确定性分片：覆盖义务按需求分组轮转，测试点按模块分块。 */
import { isDict, slugifyIdentifier } from './common.js';

export interface Shard {
  shard_id: string;
  ids: string[];
}

export interface TestPointShard extends Shard {
  module: string;
  case_id_prefix: string;
}

function requirementKey(obligation: Record<string, unknown>): string {
  const refs = Array.isArray(obligation['source_refs'])
    ? obligation['source_refs']
    : [];
  for (const ref of refs) {
    if (!isDict(ref)) continue;
    for (const key of ['requirement_id', 'requirement_ids', 'id']) {
      const value = ref[key];
      if (typeof value === 'string' && value) return value;
    }
  }
  const target = obligation['target'];
  if (isDict(target) && typeof target['id'] === 'string') return target['id'];
  return '';
}

export function partitionObligations(
  obligations: Array<Record<string, unknown>>,
  maxShards: number,
): Shard[] {
  const rows = obligations
    .filter(isDict)
    .filter(
      (obligation) =>
        typeof obligation['obligation_id'] === 'string' &&
        obligation['obligation_id'],
    )
    .map((obligation) => ({
      id: obligation['obligation_id'] as string,
      key: requirementKey(obligation),
    }))
    .sort(
      (left, right) =>
        left.key.localeCompare(right.key) || left.id.localeCompare(right.id),
    );

  if (rows.length === 0) return [];

  const requested = Math.max(1, Math.floor(maxShards) || 1);
  const count = Math.min(requested, rows.length);
  const shards: Shard[] = Array.from({ length: count }, (_, index) => ({
    shard_id: `S${index + 1}`,
    ids: [],
  }));
  rows.forEach((row, index) => {
    shards[index % count].ids.push(row.id);
  });
  return shards;
}

export function shardCasePrefix(module: string, shardIndex: number): string {
  const normalized = module.toUpperCase().replace(/_/g, '-');
  return `TC-${normalized}-${String(shardIndex).padStart(2, '0')}-`;
}

export function partitionTestPoints(
  points: Array<Record<string, unknown>>,
  maxShards: number,
  chunkSize: number,
): TestPointShard[] {
  const rows = points
    .filter(isDict)
    .filter((point) => typeof point['id'] === 'string' && point['id']);
  if (rows.length === 0) return [];

  const byModule = new Map<string, string[]>();
  for (const point of rows) {
    const module = slugifyIdentifier(point['module'] || 'unassigned');
    if (!byModule.has(module)) byModule.set(module, []);
    byModule.get(module)?.push(String(point['id']));
  }

  const requestedShards = Math.max(1, Math.floor(maxShards) || 1);
  const requestedChunk = Math.max(1, Math.floor(chunkSize) || 1);
  const effectiveChunk = Math.max(
    requestedChunk,
    Math.ceil(rows.length / requestedShards),
  );

  const shards: TestPointShard[] = [];
  for (const module of [...byModule.keys()].sort()) {
    const ids = byModule.get(module) ?? [];
    for (
      let index = 0, part = 1;
      index < ids.length;
      index += effectiveChunk, part += 1
    ) {
      shards.push({
        shard_id: `${module}-${part}`,
        module,
        ids: ids.slice(index, index + effectiveChunk),
        case_id_prefix: shardCasePrefix(module, part),
      });
    }
  }
  return shards;
}
