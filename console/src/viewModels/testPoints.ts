import { HttpError } from '../errors.js';

export interface TestPointView {
  id: string;
  title: string;
  module: string;
  category: string;
  priority?: string;
  riskLevel?: string;
  status: string;
  requirementIds: string[];
  ruleIds: string[];
  designMethods: string[];
  coverageDimensions: string[];
  interfaceRefs: unknown[];
  expectedSummary?: string;
  sourceRefs: unknown[];
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function testPointsView(
  data: Record<string, unknown>,
): { kind: 'test_points'; items: TestPointView[] } {
  const raw = data.test_points;
  if (!Array.isArray(raw)) {
    throw new HttpError(
      422,
      'invalid_artifact',
      'test_point_ir.test_points must be an array',
    );
  }
  const items = raw.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new HttpError(422, 'invalid_artifact', 'invalid test point entry');
    }
    const point = entry as Record<string, unknown>;
    return {
      id: str(point.id),
      title: str(point.title),
      module: str(point.module),
      category: str(point.category),
      priority: typeof point.priority === 'string' ? point.priority : undefined,
      riskLevel:
        typeof point.risk_level === 'string' ? point.risk_level : undefined,
      status: str(point.status),
      requirementIds: asArray(point.requirement_ids).map(String),
      ruleIds: asArray(point.rule_ids).map(String),
      designMethods: asArray(point.design_methods).map(String),
      coverageDimensions: asArray(point.coverage_dimensions).map(String),
      interfaceRefs: asArray(point.interface_refs),
      expectedSummary:
        typeof point.expected_summary === 'string'
          ? point.expected_summary
          : undefined,
      sourceRefs: asArray(point.source_refs),
    };
  });
  return { kind: 'test_points', items };
}
