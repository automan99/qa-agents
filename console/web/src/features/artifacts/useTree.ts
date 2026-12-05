import { useQuery } from '@tanstack/react-query';
import { getTree } from '../../api/endpoints';
import type { TreeNode } from '../../api/types';

export type TreeType = 'test_points' | 'test_cases';

/** Fetch the feature/layer/requirement hierarchy for an artifact type. */
export function useTree(
  projectId: string,
  runId: string,
  type: TreeType,
  enabled = true,
) {
  return useQuery({
    queryKey: ['tree', projectId, runId, type],
    queryFn: () => getTree(projectId, runId, type),
    enabled,
  });
}

/** Collect every leaf id in a node's subtree (used to filter the sibling view). */
export function collectLeafIds(node: TreeNode): string[] {
  const ids = (node.leaves ?? []).map((leaf) => leaf.id);
  for (const child of node.children ?? []) {
    ids.push(...collectLeafIds(child));
  }
  return ids;
}
