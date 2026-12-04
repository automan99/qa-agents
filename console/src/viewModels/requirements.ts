import { HttpError } from '../errors.js';

export interface RequirementView {
  id: string;
  title: string;
  description: string;
  type: string;
  priority: string;
  status: string;
  trustLevel: string;
  confidence: number;
  sourceRefs: unknown[];
  ambiguities: unknown[];
  coveredTestPointIds: string[];
  uncovered: boolean;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function requirementsView(
  data: Record<string, unknown>,
  traceability?: Record<string, unknown>,
): { kind: 'requirements'; items: RequirementView[] } {
  const raw = data.requirements;
  if (!Array.isArray(raw)) {
    throw new HttpError(
      422,
      'invalid_artifact',
      'requirement_ir.requirements must be an array',
    );
  }
  const uncovered = new Set(
    asArray(traceability?.uncovered_requirements).filter(
      (value): value is string => typeof value === 'string',
    ),
  );
  const covered = new Map<string, string[]>();
  for (const edge of asArray(traceability?.edges)) {
    if (!edge || typeof edge !== 'object') {
      continue;
    }
    const record = edge as Record<string, unknown>;
    if (
      record.relation === 'COVERED_BY' &&
      typeof record.from === 'string' &&
      typeof record.to === 'string'
    ) {
      const ids = covered.get(record.from) ?? [];
      if (!ids.includes(record.to)) {
        ids.push(record.to);
      }
      covered.set(record.from, ids);
    }
  }
  const items = raw.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new HttpError(422, 'invalid_artifact', 'invalid requirement entry');
    }
    const requirement = entry as Record<string, unknown>;
    const id = typeof requirement.id === 'string' ? requirement.id : '';
    return {
      id,
      title: String(requirement.title ?? ''),
      description: String(requirement.description ?? ''),
      type: String(requirement.type ?? ''),
      priority: String(requirement.priority ?? ''),
      status: String(requirement.status ?? ''),
      trustLevel: String(requirement.trust_level ?? ''),
      confidence:
        typeof requirement.confidence === 'number' ? requirement.confidence : 0,
      sourceRefs: asArray(requirement.source_refs),
      ambiguities: asArray(requirement.ambiguities),
      coveredTestPointIds: covered.get(id) ?? [],
      uncovered: uncovered.has(id),
    };
  });
  return { kind: 'requirements', items };
}
