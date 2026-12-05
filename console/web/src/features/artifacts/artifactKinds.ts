export type ArtifactRenderKind =
  | 'requirements'
  | 'business_rules'
  | 'strategy'
  | 'test_points'
  | 'test_cases'
  | 'risks'
  | 'review'
  | 'workflow_plan'
  | 'import_report'
  | 'legacy_mapping'
  | 'preflight_report'
  | 'execution_report'
  | 'flake_report'
  | 'automation_review'
  | 'automation_change'
  | 'automation_design'
  | 'automation_plan'
  | 'automation_plan_incremental'
  | 'code_manifest'
  | 'environment_profile'
  | 'automation_coverage';

export interface ArtifactKindDef {
  kind: ArtifactRenderKind;
  artifactType: string;
  label: string;
  /** Aggregate raw file for this type; per-case files must not win the race. */
  canonicalFile: string;
}

/**
 * Canonical artifact ordering for the left type rail. `artifactType` values
 * mirror what the console API infers from the run's artifact files.
 */
export const ARTIFACT_KINDS: ArtifactKindDef[] = [
  {
    kind: 'requirements',
    artifactType: 'requirement_ir',
    label: '需求',
    canonicalFile: 'requirement-ir.json',
  },
  {
    kind: 'business_rules',
    artifactType: 'business_rule_ir',
    label: '业务规则',
    canonicalFile: 'business-rule-ir.json',
  },
  {
    kind: 'strategy',
    artifactType: 'strategy_ir',
    label: '策略',
    canonicalFile: 'strategy-ir.json',
  },
  {
    kind: 'test_points',
    artifactType: 'test_point_ir',
    label: '测试点',
    canonicalFile: 'test-point-ir.json',
  },
  {
    kind: 'test_cases',
    artifactType: 'test_case_ir',
    label: '测试用例',
    canonicalFile: 'test-case-ir.json',
  },
  {
    kind: 'risks',
    artifactType: 'risk_ir',
    label: '风险',
    canonicalFile: 'risk-ir.json',
  },
  {
    kind: 'review',
    artifactType: 'review_report',
    label: '评审',
    canonicalFile: 'review-report.json',
  },
  {
    kind: 'workflow_plan',
    artifactType: 'workflow_plan_ir',
    label: '运行计划',
    canonicalFile: 'workflow-plan-ir.json',
  },
  {
    kind: 'import_report',
    artifactType: 'import_report_ir',
    label: '用例导入',
    canonicalFile: 'import-report-ir.json',
  },
  {
    kind: 'legacy_mapping',
    artifactType: 'legacy_mapping_ir',
    label: 'Legacy 映射',
    canonicalFile: 'legacy-mapping-ir.json',
  },
  {
    kind: 'preflight_report',
    artifactType: 'preflight_report_ir',
    label: '执行预检',
    canonicalFile: 'preflight-report-ir.json',
  },
  {
    kind: 'execution_report',
    artifactType: 'execution_report_ir',
    label: '执行结果',
    canonicalFile: 'execution-report-ir.json',
  },
  {
    kind: 'flake_report',
    artifactType: 'flake_report_ir',
    label: 'Flake 分析',
    canonicalFile: 'flake-report-ir.json',
  },
  {
    kind: 'automation_review',
    artifactType: 'automation_review_report',
    label: '自动化评审',
    canonicalFile: 'automation-review-report.json',
  },
  {
    kind: 'automation_change',
    artifactType: 'automation_change_set',
    label: '自动化变更',
    canonicalFile: 'automation-change-set.json',
  },
  {
    kind: 'automation_design',
    artifactType: 'automation_design_ir',
    label: '自动化设计',
    canonicalFile: 'automation-design-ir.json',
  },
  {
    kind: 'automation_plan',
    artifactType: 'automation_plan_ir',
    label: '自动化规划',
    canonicalFile: 'automation-plan-ir.json',
  },
  {
    kind: 'automation_plan_incremental',
    artifactType: 'automation_plan_incremental_ir',
    label: '增量计划',
    canonicalFile: 'automation-plan-incremental-ir.json',
  },
  {
    kind: 'code_manifest',
    artifactType: 'code_manifest',
    label: '代码清单',
    canonicalFile: 'code-manifest.json',
  },
  {
    kind: 'environment_profile',
    artifactType: 'environment_profile_ir',
    label: '环境 profile',
    canonicalFile: 'environment-profile-ir.json',
  },
  {
    kind: 'automation_coverage',
    artifactType: 'automation_coverage_ir',
    label: '三层覆盖',
    canonicalFile: 'automation-coverage-ir.json',
  },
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
