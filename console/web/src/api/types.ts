export interface RunStatus {
  run_id: string;
  project_id: string;
  dag: string;
  state: string;
  current_phase: string | null;
  active_phases: string[];
  phases: Record<
    string,
    { status: string; started_at?: string; finished_at?: string }
  >;
  gates: Record<string, string>;
  progress: {
    total_modules: number;
    finished_modules: number;
    running_modules: string[];
  };
  pending_decisions: { source: string; message: string; id?: string }[];
  decisions: DecisionRecord[];
  decision_errors?: string[];
  hitl?: HitlConfig | null;
  reviews?: ReviewSummary[];
  pending_reviews?: ReviewSummary[];
  review_errors?: string[];
  has_waivers?: boolean;
  last_event_at: string | null;
}

export type HitlStage = 'requirement' | 'strategy' | 'test_points' | 'cases';

export interface HitlConfig {
  requirement: boolean;
  strategy: boolean;
  test_points: boolean;
  cases: boolean;
}

export type ReviewStatus =
  | 'open'
  | 'changes_requested'
  | 'approved'
  | 'cancelled';

export type ReviewItemKind = 'artifact' | 'test_point' | 'test_case';

export interface ReviewMark {
  item_id: string;
  artifact: string;
  item_kind: ReviewItemKind;
  verdict: 'problem';
  note: string;
  suggestion: string | null;
  content_hash: string;
  created_at: string;
  created_by: string;
  carried_from: string | null;
}

export interface ReviewTarget {
  artifact: string;
  path: string;
  item_kind: ReviewItemKind;
  content_hash: string;
  item_count: number;
}

export interface ReviewRecord {
  schema_version: '1.0';
  review_id: string;
  run_id: string;
  project_id: string;
  dag: string;
  stage: HitlStage;
  phase: string;
  round: number;
  previous_review_id: string | null;
  status: ReviewStatus;
  targets: ReviewTarget[];
  item_hashes: Record<string, string>;
  marks: ReviewMark[];
  changed_items: string[];
  created_at: string;
  created_by: string;
  submitted_at: string | null;
  submitted_by: string | null;
  approved_at: string | null;
  approved_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface ReviewView extends ReviewRecord {
  stale: boolean;
  active: boolean;
}

/** Compact review entry embedded in `RunStatus`. */
export interface ReviewSummary {
  review_id: string;
  stage: HitlStage;
  phase?: string;
  round: number;
  status: ReviewStatus;
  created_at: string;
  submitted_at: string | null;
  mark_count: number;
}

export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
}

export interface DecisionAnswer {
  option_id: string | null;
  text: string;
  custom: string | null;
}

export interface DecisionRecord {
  schema_version: '1.0';
  decision_id: string;
  run_id: string;
  project_id: string;
  phase: string;
  agent: string | null;
  kind: 'clarify' | 'choose' | 'confirm';
  question: string;
  context: string | null;
  options: DecisionOption[];
  allow_custom: boolean;
  blocking: boolean;
  dedupe_key: string | null;
  source_refs: Array<Record<string, unknown>>;
  status: 'open' | 'answered' | 'expired' | 'cancelled';
  answer: DecisionAnswer | null;
  answered_via: 'cli' | 'console' | null;
  answered_by: string | null;
  created_at: string;
  answered_at: string | null;
  expires_at: string | null;
  consumed_at: string | null;
}

export type TodoTone = 'normal' | 'warning' | 'danger';

export interface RunSignals {
  pendingReviews: number;
  openDecisions: number;
  failedGates: number;
  todoCount: number;
  tone: TodoTone;
  breakdown: { reviews: number; decisions: number; gates: number };
}

export type ReportKind = 'design' | 'automation';

export interface RunReportSummary {
  kind: ReportKind;
  title: string;
  filename: string;
  available: boolean;
  generatedAt: string | null;
  gateId: string;
}

export interface RunReportDetail extends RunReportSummary {
  markdown: string | null;
}

export interface RunListItem {
  projectId: string;
  runId: string;
  dag: string;
  state: string;
  currentPhase: string | null;
  updatedAt: string;
  lastEventAt: string | null;
  signals: RunSignals | null;
  /** Always sent by the API; optional until every fixture sets it. */
  hasReport?: boolean;
}

export type InboxKind = 'review' | 'decision' | 'gate';

export interface InboxItem {
  id: string;
  kind: InboxKind;
  projectId: string;
  runId: string;
  dag: string;
  phase: string | null;
  count: number;
  reason: string;
  href: string;
  tone: 'danger' | 'warning' | 'accent';
  updatedAt: string;
}

export interface RunningRun {
  projectId: string;
  runId: string;
  dag: string;
  state: string;
  currentPhase: string | null;
  progress: {
    totalModules: number;
    finishedModules: number;
    runningModules: string[];
  };
  lastEventAt: string | null;
}

export interface CompletedRun {
  projectId: string;
  runId: string;
  dag: string;
  state: string;
  completedAt: string;
  /** Always sent by the API; optional until every fixture sets it. */
  hasReport?: boolean;
}

export interface HealthItem {
  id: string;
  kind: 'missing_design' | 'unlinked_scripts' | 'uncommitted';
  label: string;
  detail?: string;
  count: number;
  href: string;
}

export interface WorkbenchView {
  inbox: InboxItem[];
  running: RunningRun[];
  completed: CompletedRun[];
  health: { items: HealthItem[]; warnings: string[] };
  counts: {
    pending: number;
    running: number;
    completed: number;
    uncommitted: number;
  };
  generatedAt: string;
  warnings: string[];
}

export interface ArtifactEntry {
  key: string;
  file: string;
  artifactType: string;
  size: number;
  modifiedAt: string;
  artifactId?: string;
}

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

export interface TestCaseView {
  caseId: string;
  title: string;
  module: string;
  priority: string;
  testType: string;
  designMethod: string;
  preconditions: string[];
  testData: unknown[];
  steps: string[];
  expectedResults: string[];
  coverageDimensions: string[];
  interfaceRefs: unknown[];
  requirementIds: string[];
  testPointIds: string[];
  riskLevel?: string;
  version: number;
  changeStatus: string;
  status: string;
}

export interface TreeNode {
  id: string;
  kind: 'feature' | 'layer' | 'sub_feature' | 'requirement' | 'unassigned';
  label: string;
  count: number;
  riskLevel?: string;
  children: TreeNode[];
  leaves: { id: string; title: string; priority?: string; riskLevel?: string }[];
}

export interface CapabilitiesView {
  pipelines: {
    id: string;
    description: string;
    phases: {
      id: string;
      name: string;
      agent: string;
      dependsOn: string[];
      gates: string[];
    }[];
  }[];
  skills: unknown[];
  methods: unknown[];
  agents: unknown[];
  rulesSummary: {
    total: number;
    byScope: Record<string, number>;
    byType: Record<string, number>;
  };
}

export interface RuleView {
  id: string;
  name: string;
  scope: string;
  type: string;
  priority: number;
  category: string;
  enabled: boolean;
  version: string;
  condition: string[];
  instruction: string[];
  validation: string[];
  overrides?: string[];
  terms?: string[];
  artifactTypes?: string[];
  file: string;
  source?: 'shipped' | 'overlay';
  editable?: boolean;
}

export interface RuleSaveRequest {
  rule: Record<string, unknown>;
  confirmDowngrade?: boolean;
}

export type RuleSaveResult =
  | { ok: true; rule: RuleView }
  | { ok: false; conflicts: string[] };

export interface SettingsView {
  root: string;
  pluginRoot: string;
  productRoot: string;
  productDirs: ProductDirsView;
  rulesRoot: string;
  rulesOverlay: string;
  allowedRoots: string[];
  nodeBin: string;
  host: string;
  port: number;
  tokenSet: boolean;
  authMode: 'token' | 'oauth';
  publicUrl: string | null;
}

export interface AuthMeView {
  authenticated: boolean;
  authMode: 'token' | 'oauth';
  user: {
    id: string;
    name: string;
    email: string | null;
  } | null;
}

export interface RunEvent {
  timestamp: string;
  event: string;
  phase: string;
  agent?: string;
  module?: string;
  status?: string;
  message?: string;
  artifact?: string;
  [key: string]: unknown;
}

export interface TreeResponse {
  kind: 'tree';
  type: 'test_points' | 'test_cases';
  roots: TreeNode[];
}

export interface WorkflowPlanBaseline {
  id: string;
  path: string;
}

export interface WorkflowPlanDetected {
  baseline: WorkflowPlanBaseline | null;
  doc_changes: string[];
  automation_profile: string;
  existing_run: string | null;
}

export interface WorkflowPlanStep {
  step_id: string;
  kind: string;
  dag: string;
  enabled: boolean;
  reason: string;
  status?: string;
}

export interface WorkflowPlanIr {
  plan_id: string;
  intent: string;
  detected: WorkflowPlanDetected;
  steps: WorkflowPlanStep[];
  confirmation: { required: boolean; decision_id: string | null };
  current_step?: string;
  reason?: string;
}

export interface ImportSummary {
  total: number;
  mapped: number;
  defaulted: number;
  unresolved: number;
  ambiguous: number;
  skipped: number;
}

export interface ImportUnresolvedEntry {
  case_id: string | null;
  field: string;
  reason: string;
}

export interface ImportFileEntry {
  source_path: string;
  case_id: string | null;
  status: string;
  mapped_fields?: string[];
  defaulted_fields?: string[];
  unresolved_fields: string[];
  skipped_fields?: string[];
  warnings?: string[];
}

export interface ImportLegacyMappingRef {
  status: string;
  mapping_file?: string;
  mapping_hash?: string;
  applied_at?: string;
}

export interface ImportReportIr {
  import_id: string;
  source_format: string;
  source_root?: string;
  profile: string;
  publish_eligible?: boolean;
  summary: ImportSummary;
  unresolved: ImportUnresolvedEntry[];
  legacy_mapping?: ImportLegacyMappingRef | null;
  files: ImportFileEntry[];
  warnings?: string[];
}

export interface LegacyMappingSummary {
  total_cases: number;
  mapped: number;
  partial: number;
  unknown: number;
}

export interface LegacyMappingCase {
  case_id: string;
  applied_fields: string[];
  skipped_fields: string[];
  remaining_unresolved: string[];
}

export interface LegacyMappingIr {
  mapping_id: string;
  applied: boolean;
  summary: LegacyMappingSummary;
  cases: LegacyMappingCase[];
  publish_eligible: boolean;
  mapping_file?: string;
  mapping_hash?: string;
}

export interface ProductDirsView {
  cases: string;
  specs: string;
  keywords: string;
  resources: string;
}

export interface CommitSummary {
  sha: string;
  shortSha: string;
  at: string;
  subject: string;
}

export interface ProductCaseSummary {
  id: string;
  caseCode: string | null;
  title: string;
  modulePath: string;
  caseType: string;
  priority: string;
  testMethod: string;
  status: string | null;
  tags: string[];
  file: string;
  legacy: boolean;
}

export interface ProductCaseStep {
  action: string;
  expected: string;
}

export interface ProductScriptLink {
  path: string;
  inferred: boolean;
}

export interface ProductCaseDetail extends ProductCaseSummary {
  requirement: string;
  preconditions: string[];
  steps: ProductCaseStep[];
  postconditions: string[];
  testData: unknown[];
  requirementIds: string[];
  testPointIds: string[];
  designMethod: string | null;
  demandId: string | null;
  extensionFields: Record<string, unknown>;
  raw: string;
  script: ProductScriptLink | null;
}

export interface ProductScriptSummary {
  path: string;
  size: number;
  modifiedAt: string;
  linkedCaseIds: string[];
  inferred: boolean;
}

export interface ProductScriptView extends ProductScriptSummary {
  text: string | null;
  binary: boolean;
  truncated: boolean;
}

export type ProductFileKind = 'design' | 'keyword' | 'resource';

export interface ProductFileEntry {
  path: string;
  size: number;
  modifiedAt: string;
}

export interface ProductFileView extends ProductFileEntry {
  kind: ProductFileKind;
  text: string | null;
  binary: boolean;
  truncated: boolean;
}

export interface RequirementSummary {
  id: string;
  name: string;
  caseCount: number;
  draftCount: number | null;
  publishedCount: number | null;
  scriptCount: number;
  unlinkedScriptCount: number;
  designFileCount: number;
  hasDesign: boolean;
  lastCommit: CommitSummary | null;
  uncommitted: boolean;
  linkedRun: { projectId: string; runId: string } | null;
}

export interface RequirementDetail extends RequirementSummary {
  designFiles: ProductFileEntry[];
  cases: ProductCaseSummary[];
  scripts: ProductScriptSummary[];
  keywordFiles: ProductFileEntry[];
  resourceFiles: ProductFileEntry[];
  commits: CommitSummary[];
  linkedRuns: { projectId: string; runId: string }[];
}

export interface ProductOverview {
  productRoot: string;
  pluginRoot: string;
  productDirs: ProductDirsView;
  branch: string | null;
  lastCommit: CommitSummary | null;
  gitAvailable: boolean;
  uncommittedCount: number;
  counts: {
    requirements: number;
    cases: number;
    scripts: number;
    designFiles: number;
    keywordFiles: number;
    resourceFiles: number;
  };
  requirements: RequirementSummary[];
  warnings: string[];
}

export interface GateDetailView {
  id: string;
  status: string;
  checked_at: string | null;
  blockers: string[];
  warnings: string[];
}

export interface CoverageObligationRowView {
  id: string;
  coverageItem: string;
  riskLevel: string;
  status: string;
  testPointIds: string[];
  testCaseIds: string[];
}

export interface CoverageSummaryView {
  counts: {
    covered: number;
    waived: number;
    notApplicable: number;
    uncovered: number;
    pending: number;
    stale: number;
  };
  items: CoverageObligationRowView[];
}

export interface GateView {
  items: GateDetailView[];
  coverage: CoverageSummaryView | null;
  warnings: string[];
}

export interface WaiverCompensatingVerificationView {
  type: string;
  description: string;
  schedule: string | null;
  evidence_ref: string | null;
}

export interface WaiverRemediationPlanView {
  description: string;
  target_date: string;
}

export interface WaiverRequestView {
  waiver_id: string;
  obligation_id: string;
  risk_level: string;
  reason_code: string;
  rationale: string;
  residual_risk: string;
  residual_risk_owner: string;
  compensating_verification: WaiverCompensatingVerificationView[];
  remediation_plan: WaiverRemediationPlanView | null;
  approved_by: string[];
  expires_at: string;
  signed: boolean;
  raw: Record<string, unknown>;
}

export interface WaiverCountsView {
  total: number;
  signed: number;
  pending: number;
  byRisk: Record<string, number>;
}

export interface WaiverLedgerView {
  total: number;
  covered: number;
  notApplicableProposed: number;
  notApplicable: number;
  waived: number;
  uncovered: number;
  pending: number;
  stale: number;
}

export interface WaiverReviewOnlyView {
  obligationId: string;
  riskLevel: string;
  coverageItem: string;
  question: string;
  rationale: string;
}

export interface WaiverCheckView {
  id: string;
  tone: 'warning' | 'danger';
  message: string;
  waiverIds: string[];
}

export interface WaiverSignedView {
  exists: boolean;
  total: number;
  waiverIds: string[];
  signedAt: string | null;
}

export interface WaiverApprovalView {
  status: 'none' | 'partial' | 'signed' | 'error';
  approvals: Array<{ id: string; name: string; at: string }>;
  requiredApprovers: number;
  activeLinkCount: number;
  lastError: string | null;
}

export interface WaiverGeneratedLinkView {
  link_id: string;
  url: string;
  expires_at: string;
}

export interface WaiverSelfApproverView {
  employee_id: string;
  name: string;
}

export type ApproveSelfDeclaredView =
  | {
      status: 'signed';
      waiver_id: string;
      coverage?: unknown;
      gate: GateCheckView;
    }
  | {
      status: 'signed_gate_failed';
      waiver_id: string;
      coverage?: unknown;
      gate: GateCheckView;
    }
  | {
      status: 'signed_coverage_failed';
      waiver_id: string;
      coverage_error: string;
    }
  | { status: 'sign_failed'; error: string };

export interface GateCheckView {
  gate: string;
  status: string;
  blockers: string[];
  warnings: string[];
}

export interface WaiverLinkRequestView {
  waiver_id?: string;
  obligation_id?: string;
  risk_level?: string;
  reason_code?: string;
  rationale?: string;
  residual_risk?: string;
  residual_risk_owner?: string;
  compensating_verification?: Array<{
    type?: string;
    description?: string;
    evidence_ref?: string;
    schedule?: string;
  }>;
  remediation_plan?: {
    description?: string;
    target_date?: string;
  } | null;
  expires_at?: string;
  [key: string]: unknown;
}

export interface WaiverLinkView {
  link: {
    link_id: string;
    waiver_id: string;
    expires_at: string;
    status: string;
  };
  waiver: WaiverLinkRequestView;
  approvals: Array<{ id: string; name: string; at: string }>;
  requiredApprovers: number;
  canApprove: boolean;
  status: string;
}

export type ApproveLinkResult =
  | {
      status: 'pending_approval';
      approvals: Array<{ id: string; name: string; at: string }>;
      required_approvers: number;
    }
  | {
      status: 'signed';
      waiver_id: string;
      gate: GateCheckView;
    }
  | {
      status: 'signed_gate_failed';
      waiver_id: string;
      gate: GateCheckView;
    }
  | {
      status: 'signed_coverage_failed';
      waiver_id: string;
      coverage_error: string;
    }
  | { status: 'sign_failed'; error: string };

export interface WaiverCommandView {
  cwd: string;
  runDir: string;
  cli: string;
  lines: string[];
  notes: string[];
  instructionsPath: string | null;
}

export interface WaiverView {
  exists: boolean;
  requests: WaiverRequestView[];
  counts: WaiverCountsView;
  ledger: WaiverLedgerView | null;
  reviewOnly: WaiverReviewOnlyView[];
  checks: WaiverCheckView[];
  signed: WaiverSignedView;
  command: WaiverCommandView;
  linkEnabled: boolean;
  approval: Record<string, WaiverApprovalView>;
  warnings: string[];
}

export interface ExecutionModuleSummaryView {
  name: string;
  total: number;
  passed: number;
  failed: number;
}

export interface ExecutionFailureView {
  caseId: string;
  message: string | null;
}

export interface ExecutionSummaryView {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  error: number;
  blocked: number;
  passRate: number;
  coverageRate: number | null;
  modules: ExecutionModuleSummaryView[];
  failures: ExecutionFailureView[];
  reportPaths: string[];
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number;
}

export interface TestPointSummaryView {
  total: number;
  covered: number;
  notApplicable: number;
  uncovered: number;
}

export interface RequirementRefView {
  path: string;
  name: string;
}

export interface WorkspaceEntryView {
  id: string;
  name: string;
  productRoot: string;
  addedAt: string;
  active: boolean;
}

export interface WorkspaceListView {
  items: WorkspaceEntryView[];
  activeId: string | null;
}

export interface DirectoryEntryView {
  name: string;
  path: string;
}

export interface DirectoryListingView {
  path: string;
  parent: string | null;
  entries: DirectoryEntryView[];
  truncated: boolean;
}

export interface RunOverviewView {
  execution: ExecutionSummaryView | null;
  testPoints: TestPointSummaryView | null;
  testCaseCount: number | null;
  automationFileCount: number | null;
  requirement: RequirementRefView | null;
  warnings: string[];
}
