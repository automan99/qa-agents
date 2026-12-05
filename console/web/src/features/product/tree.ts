import type { ProductCaseSummary, RequirementSummary } from '../../api/types';

export interface ProductTreeNode {
  id: string;
  label: string;
  count: number;
  requirementId: string | null;
  children: ProductTreeNode[];
}

function categoryCounts(node: ProductTreeNode): number {
  if (node.requirementId !== null) {
    return node.count;
  }
  node.count = node.children.reduce(
    (total, child) => total + categoryCounts(child),
    0,
  );
  return node.count;
}

function sortCategories(node: ProductTreeNode): void {
  if (node.id === 'root' || node.id.startsWith('cat:')) {
    node.children.sort((left, right) =>
      left.label.localeCompare(right.label, 'zh-CN'),
    );
  }
  for (const child of node.children) {
    sortCategories(child);
  }
}

export function buildProductTree(
  requirements: RequirementSummary[],
  cases: ProductCaseSummary[],
  casesDir: string,
): ProductTreeNode {
  const root: ProductTreeNode = {
    id: 'root',
    label: `${casesDir}/`,
    count: requirements.reduce((total, item) => total + item.caseCount, 0),
    requirementId: null,
    children: [],
  };
  const requirementNodes = new Map<string, ProductTreeNode>();

  for (const requirement of requirements) {
    const segments = requirement.id.split('/').filter((part) => part !== '');
    let parent = root;
    let path = '';
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      path = path === '' ? segment : `${path}/${segment}`;
      if (index === segments.length - 1) {
        const node: ProductTreeNode = {
          id: `req:${requirement.id}`,
          label: requirement.name || segment,
          count: requirement.caseCount,
          requirementId: requirement.id,
          children: [],
        };
        parent.children.push(node);
        requirementNodes.set(requirement.id, node);
      } else {
        let node = parent.children.find(
          (child) =>
            child.id === `cat:${path}` && child.requirementId === null,
        );
        if (node === undefined) {
          node = {
            id: `cat:${path}`,
            label: segment,
            count: 0,
            requirementId: null,
            children: [],
          };
          parent.children.push(node);
        }
        parent = node;
      }
    }
  }

  for (const child of root.children) {
    categoryCounts(child);
  }

  const casesByRequirement = new Map<string, ProductCaseSummary[]>();
  for (const item of cases) {
    let best: string | null = null;
    for (const requirement of requirements) {
      const prefix = `${casesDir}/${requirement.id}/`;
      if (
        item.file.startsWith(prefix) &&
        (best === null || requirement.id.length > best.length)
      ) {
        best = requirement.id;
      }
    }
    if (best !== null) {
      const list = casesByRequirement.get(best) ?? [];
      list.push(item);
      casesByRequirement.set(best, list);
    }
  }

  for (const [requirementId, list] of casesByRequirement) {
    const requirementNode = requirementNodes.get(requirementId);
    if (requirementNode === undefined) {
      continue;
    }
    for (const item of list) {
      const parts = item.modulePath.split('/').filter((part) => part !== '');
      const modules = parts.length === 0 ? ['未分类'] : parts;
      let parent = requirementNode;
      let path = '';
      for (const part of modules) {
        path = path === '' ? part : `${path}/${part}`;
        let node = parent.children.find(
          (child) => child.id === `mod:${requirementId}/${path}`,
        );
        if (node === undefined) {
          node = {
            id: `mod:${requirementId}/${path}`,
            label: part,
            count: 0,
            requirementId,
            children: [],
          };
          parent.children.push(node);
        }
        node.count += 1;
        parent = node;
      }
    }
  }

  sortCategories(root);
  return root;
}

export function filterCases(
  cases: ProductCaseSummary[],
  query: string,
): ProductCaseSummary[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') {
    return cases;
  }
  return cases.filter((item) =>
    [item.id, item.title, item.modulePath].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
}
