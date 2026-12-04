import { HttpError } from '../errors.js';

export interface StrategyView {
  strategyId: string;
  riskLevel: string;
  objectives: string[];
  scope: unknown;
  testDimensions: string[];
  methods: { name: string; rationale: string; risksCovered: unknown[] }[];
  coverageTargets: Record<string, unknown>;
  keyScenarios: string[];
  inapplicableMethods: unknown[];
  pendingItems: unknown[];
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function strategyView(
  data: Record<string, unknown>,
): { kind: 'strategy'; strategy: StrategyView } {
  const rawMethods = data.methods;
  if (rawMethods !== undefined && !Array.isArray(rawMethods)) {
    throw new HttpError(422, 'invalid_artifact', 'strategy.methods must be an array');
  }
  const methods = asArray(rawMethods).map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new HttpError(422, 'invalid_artifact', 'invalid strategy method');
    }
    const method = entry as Record<string, unknown>;
    return {
      name: String(method.name ?? ''),
      rationale: String(method.rationale ?? ''),
      risksCovered: asArray(method.risks_covered),
    };
  });
  return {
    kind: 'strategy',
    strategy: {
      strategyId: String(data.strategy_id ?? ''),
      riskLevel: String(data.risk_level ?? ''),
      objectives: asArray(data.objectives).map(String),
      scope: data.scope,
      testDimensions: asArray(data.test_dimensions).map(String),
      methods,
      coverageTargets:
        data.coverage_targets && typeof data.coverage_targets === 'object'
          ? (data.coverage_targets as Record<string, unknown>)
          : {},
      keyScenarios: asArray(data.key_scenarios).map(String),
      inapplicableMethods: asArray(data.inapplicable_methods),
      pendingItems: asArray(data.pending_items),
    },
  };
}
