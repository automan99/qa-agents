export interface TreeNode {
  id: string;
  kind: 'feature' | 'layer' | 'sub_feature' | 'requirement' | 'unassigned';
  label: string;
  count: number;
  riskLevel?: string;
  children: TreeNode[];
  leaves: { id: string; title: string; priority?: string; riskLevel?: string }[];
}

interface NormalizedLeaf {
  id: string;
  title: string;
  priority?: string;
  riskLevel?: string;
  requirementIds: string[];
  module: string;
}

interface RequirementInfo {
  id: string;
  title: string;
  feature: string;
  layer: string;
  subFeature?: string;
}

interface ReqAcc {
  id: string;
  label: string;
  leaves: NormalizedLeaf[];
}

interface SubAcc {
  id: string;
  label: string;
  order: number;
  reqs: Map<string, ReqAcc>;
}

interface LayerAcc {
  id: string;
  label: string;
  order: number;
  subs: Map<string, SubAcc>;
  reqs: Map<string, ReqAcc>;
}

interface FeatureAcc {
  id: string;
  label: string;
  order: number;
  layers: Map<string, LayerAcc>;
}

const RISK_RANK: Record<string, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function maxRisk(values: Array<string | undefined>): string | undefined {
  let best: string | undefined;
  let bestRank = 0;
  for (const value of values) {
    if (!value) {
      continue;
    }
    const rank = RISK_RANK[value] ?? 0;
    if (rank > bestRank) {
      best = value;
      bestRank = rank;
    }
  }
  return best;
}

function normalizeRequirements(requirements: unknown[]): Map<string, RequirementInfo> {
  const map = new Map<string, RequirementInfo>();
  for (const entry of requirements) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const id = str(record.id);
    if (!id) {
      continue;
    }
    map.set(id, {
      id,
      title: str(record.title),
      feature: str(record.feature_ref),
      layer: str(record.layer),
      subFeature: str(record.sub_feature_ref) || undefined,
    });
  }
  return map;
}

function normalizeLeaves(
  leaves: unknown[],
  type: 'test_points' | 'test_cases',
): NormalizedLeaf[] {
  const normalized: NormalizedLeaf[] = [];
  for (const entry of leaves) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const id = type === 'test_points' ? str(record.id) : str(record.case_id);
    if (!id) {
      continue;
    }
    normalized.push({
      id,
      title: str(record.title),
      priority: typeof record.priority === 'string' ? record.priority : undefined,
      riskLevel:
        typeof record.risk_level === 'string' ? record.risk_level : undefined,
      requirementIds: asArray(record.requirement_ids).map(String),
      module: str(record.module),
    });
  }
  return normalized;
}

function reqNode(acc: ReqAcc): TreeNode {
  const leaves = [...acc.leaves].sort((a, b) => a.id.localeCompare(b.id));
  return {
    id: acc.id,
    kind: 'requirement',
    label: acc.label,
    count: leaves.length,
    riskLevel: maxRisk(leaves.map((leaf) => leaf.riskLevel)),
    children: [],
    leaves: leaves.map((leaf) => ({
      id: leaf.id,
      title: leaf.title,
      priority: leaf.priority,
      riskLevel: leaf.riskLevel,
    })),
  };
}

function subNode(acc: SubAcc): TreeNode {
  const children = [...acc.reqs.values()]
    .map(reqNode)
    .sort((a, b) => a.id.localeCompare(b.id));
  return {
    id: acc.id,
    kind: 'sub_feature',
    label: acc.label,
    count: children.reduce((sum, child) => sum + child.count, 0),
    riskLevel: maxRisk(children.map((child) => child.riskLevel)),
    children,
    leaves: [],
  };
}

function layerNode(acc: LayerAcc): TreeNode {
  const children = [
    ...[...acc.subs.values()].map(subNode),
    ...[...acc.reqs.values()].map(reqNode),
  ].sort((a, b) => a.id.localeCompare(b.id));
  return {
    id: acc.id,
    kind: 'layer',
    label: acc.label,
    count: children.reduce((sum, child) => sum + child.count, 0),
    riskLevel: maxRisk(children.map((child) => child.riskLevel)),
    children,
    leaves: [],
  };
}

function featureNode(acc: FeatureAcc, layerIndex: Map<string, number>): TreeNode {
  const layers = [...acc.layers.values()]
    .sort((a, b) => {
      const ai = layerIndex.get(a.label) ?? Number.MAX_SAFE_INTEGER;
      const bi = layerIndex.get(b.label) ?? Number.MAX_SAFE_INTEGER;
      return ai - bi || a.order - b.order;
    })
    .map(layerNode);
  return {
    id: acc.id,
    kind: 'feature',
    label: acc.label,
    count: layers.reduce((sum, layer) => sum + layer.count, 0),
    riskLevel: maxRisk(layers.map((layer) => layer.riskLevel)),
    children: layers,
    leaves: [],
  };
}

export function buildTree(
  requirements: unknown[],
  leaves: unknown[],
  options: { type: 'test_points' | 'test_cases'; layers?: string[] },
): TreeNode[] {
  const requirementMap = normalizeRequirements(requirements);
  const normalizedLeaves = normalizeLeaves(leaves, options.type);
  const layerIndex = new Map(
    (options.layers ?? []).map((label, index) => [label, index]),
  );
  const features = new Map<string, FeatureAcc>();
  let featureOrder = 0;
  let layerOrder = 0;
  let subOrder = 0;

  for (const leaf of normalizedLeaves) {
    const primaryId = leaf.requirementIds.find((id) => requirementMap.has(id));
    const requirement: RequirementInfo = primaryId
      ? (requirementMap.get(primaryId) as RequirementInfo)
      : {
          id: 'UNMAPPED',
          title: '',
          feature: '',
          layer: '',
        };
    const featureLabel = requirement.feature || leaf.module || '未分类特性';
    const layerLabel = requirement.layer || '未分层';
    const subLabel = requirement.subFeature;

    let feature = features.get(featureLabel);
    if (!feature) {
      feature = {
        id: `feature:${featureLabel}`,
        label: featureLabel,
        order: featureOrder++,
        layers: new Map(),
      };
      features.set(featureLabel, feature);
    }
    let layer = feature.layers.get(layerLabel);
    if (!layer) {
      layer = {
        id: `layer:${featureLabel}/${layerLabel}`,
        label: layerLabel,
        order: layerOrder++,
        subs: new Map(),
        reqs: new Map(),
      };
      feature.layers.set(layerLabel, layer);
    }
    let reqs: Map<string, ReqAcc>;
    if (subLabel) {
      let sub = layer.subs.get(subLabel);
      if (!sub) {
        sub = {
          id: `sub:${featureLabel}/${layerLabel}/${subLabel}`,
          label: subLabel,
          order: subOrder++,
          reqs: new Map(),
        };
        layer.subs.set(subLabel, sub);
      }
      reqs = sub.reqs;
    } else {
      reqs = layer.reqs;
    }
    let requirementAcc = reqs.get(requirement.id);
    if (!requirementAcc) {
      requirementAcc = {
        id: `req:${featureLabel}/${layerLabel}/${subLabel ? `${subLabel}/` : ''}${requirement.id}`,
        label: `${requirement.id} ${requirement.title}`.trim(),
        leaves: [],
      };
      reqs.set(requirement.id, requirementAcc);
    }
    requirementAcc.leaves.push(leaf);
  }

  return [...features.values()]
    .sort((a, b) => a.order - b.order)
    .map((feature) => featureNode(feature, layerIndex));
}
