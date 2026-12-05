export type ArtifactRenderKind =
  | 'requirements'
  | 'business_rules'
  | 'strategy'
  | 'test_points'
  | 'test_cases'
  | 'risks'
  | 'review';

export interface ArtifactKindDef {
  kind: ArtifactRenderKind;
  artifactType: string;
  label: string;
}

/**
 * Canonical artifact ordering for the left type rail. `artifactType` values
 * mirror what the console API infers from the run's artifact files.
 */
export const ARTIFACT_KINDS: ArtifactKindDef[] = [
  { kind: 'requirements', artifactType: 'requirement_ir', label: '需求' },
  {
    kind: 'business_rules',
    artifactType: 'business_rule_ir',
    label: '业务规则',
  },
  { kind: 'strategy', artifactType: 'strategy_ir', label: '策略' },
  { kind: 'test_points', artifactType: 'test_point_ir', label: '测试点' },
  { kind: 'test_cases', artifactType: 'test_case_ir', label: '测试用例' },
  { kind: 'risks', artifactType: 'risk_ir', label: '风险' },
  { kind: 'review', artifactType: 'review_report', label: '评审' },
];

/**
 * Resolve an `initialType` supplied by callers (kind id, artifact type, or
 * Chinese label) to a canonical artifact kind. Unknown values are ignored.
 */
export function findArtifactKind(
  value: string | undefined,
): ArtifactKindDef | undefined {
  if (!value) {
    return undefined;
  }
  const needle = value.trim();
  return ARTIFACT_KINDS.find(
    (def) =>
      def.kind === needle ||
      def.artifactType === needle ||
      def.label === needle,
  );
}
