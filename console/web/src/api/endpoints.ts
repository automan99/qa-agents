import { apiDelete, apiGet, apiPost, apiPut } from './client';
import type {
  ArtifactEntry,
  AuthMeView,
  CapabilitiesView,
  DecisionRecord,
  DirectoryListingView,
  GateView,
  GateCheckView,
  HitlConfig,
  ProductCaseDetail,
  ProductCaseSummary,
  ProductFileKind,
  ProductFileView,
  ProductOverview,
  ProductScriptView,
  RequirementDetail,
  RequirementSummary,
  RequirementView,
  ReportKind,
  ReviewRecord,
  ReviewView,
  RuleSaveRequest,
  RuleSaveResult,
  RuleView,
  RunEvent,
  RunListItem,
  RunOverviewView,
  RunReportDetail,
  RunReportSummary,
  RunStatus,
  SettingsView,
  StrategyView,
  TestCaseView,
  TestPointView,
  TreeResponse,
  WaiverGeneratedLinkView,
  WaiverLinkView,
  ApproveLinkResult,
  ApproveSelfDeclaredView,
  WaiverSelfApproverView,
  WaiverView,
  WorkbenchView,
  WorkspaceListView,
} from './types';

function runPath(projectId: string, runId: string): string {
  return `/api/runs/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}`;
}

export function getProjects(): Promise<{ items: string[] }> {
  return apiGet('/api/projects');
}

export function getWorkspaces(): Promise<WorkspaceListView> {
  return apiGet('/api/workspaces');
}

export function addWorkspace(path: string): Promise<WorkspaceListView> {
  return apiPost('/api/workspaces', { path });
}

export function activateWorkspace(id: string): Promise<WorkspaceListView> {
  return apiPut('/api/workspaces/active', { id });
}

export function browseDirectories(
  path?: string,
): Promise<DirectoryListingView> {
  const query = path ? `?path=${encodeURIComponent(path)}` : '';
  return apiGet(`/api/fs/dirs${query}`);
}

export function getRuns(): Promise<{ items: RunListItem[] }> {
  return apiGet('/api/runs');
}

export function getRun(
  projectId: string,
  runId: string,
): Promise<RunStatus & { runDir: string }> {
  return apiGet(runPath(projectId, runId));
}

export function getRunGates(
  projectId: string,
  runId: string,
): Promise<GateView> {
  return apiGet(`${runPath(projectId, runId)}/gates`);
}

export function getRunReports(
  projectId: string,
  runId: string,
): Promise<{ items: RunReportSummary[] }> {
  return apiGet(`${runPath(projectId, runId)}/reports`);
}

export function getRunReport(
  projectId: string,
  runId: string,
  kind: ReportKind,
): Promise<RunReportDetail> {
  return apiGet(
    `${runPath(projectId, runId)}/reports/${encodeURIComponent(kind)}`,
  );
}

export function getRunWaivers(
  projectId: string,
  runId: string,
): Promise<WaiverView> {
  return apiGet(`${runPath(projectId, runId)}/waivers`);
}

export function getWaiverLinks(
  projectId: string,
  runId: string,
  waiverId: string,
): Promise<{ links: WaiverGeneratedLinkView[] }> {
  return apiPost(
    `${runPath(projectId, runId)}/waivers/${encodeURIComponent(
      waiverId,
    )}/links`,
    {},
  );
}

export function resetWaiverApprovals(
  projectId: string,
  runId: string,
  waiverId: string,
): Promise<{ ok: true }> {
  return apiPost(
    `${runPath(projectId, runId)}/waivers/${encodeURIComponent(
      waiverId,
    )}/approvals/reset`,
    {},
  );
}

export function approveWaiverSelfDeclared(
  projectId: string,
  runId: string,
  waiverId: string,
  approvers: WaiverSelfApproverView[],
  note?: string,
): Promise<ApproveSelfDeclaredView> {
  const body =
    note && note.trim() !== ''
      ? { approvers, note: note.trim() }
      : { approvers };
  return apiPost(
    `${runPath(projectId, runId)}/waivers/${encodeURIComponent(
      waiverId,
    )}/approve`,
    body,
  );
}

export function rerunGate(
  projectId: string,
  runId: string,
  gate: 'G4',
): Promise<GateCheckView> {
  return apiPost(
    `${runPath(projectId, runId)}/gates/${encodeURIComponent(
      gate,
    )}/run`,
    {},
  );
}

export function getWaiverLink(token: string): Promise<WaiverLinkView> {
  return apiGet(`/api/waiver-links/${encodeURIComponent(token)}`);
}

export function approveWaiverLink(
  token: string,
): Promise<ApproveLinkResult> {
  return apiPost(
    `/api/waiver-links/${encodeURIComponent(token)}/approve`,
    {},
  );
}

export function getRunOverview(
  projectId: string,
  runId: string,
): Promise<RunOverviewView> {
  return apiGet(`${runPath(projectId, runId)}/overview`);
}

export function getDecisions(
  projectId: string,
  runId: string,
  status?: string,
): Promise<{ items: DecisionRecord[]; errors: string[] }> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiGet(`${runPath(projectId, runId)}/decisions${query}`);
}

export function answerDecision(
  projectId: string,
  runId: string,
  decisionId: string,
  body: { option_id?: string; custom?: string },
): Promise<{ ok: true; decision: DecisionRecord; notified?: boolean }> {
  return apiPost(
    `${runPath(projectId, runId)}/decisions/${encodeURIComponent(
      decisionId,
    )}/answer`,
    body,
  );
}

export function getReviews(
  projectId: string,
  runId: string,
  options: { stage?: string; status?: string; allRounds?: boolean } = {},
): Promise<{ items: ReviewView[]; errors: string[] }> {
  const params = new URLSearchParams();
  if (options.stage) {
    params.set('stage', options.stage);
  }
  if (options.status) {
    params.set('status', options.status);
  }
  if (options.allRounds) {
    params.set('all_rounds', '1');
  }
  const query = params.toString();
  return apiGet(
    `${runPath(projectId, runId)}/reviews${query ? `?${query}` : ''}`,
  );
}

export function getReview(
  projectId: string,
  runId: string,
  reviewId: string,
): Promise<ReviewView> {
  return apiGet(
    `${runPath(projectId, runId)}/reviews/${encodeURIComponent(reviewId)}`,
  );
}

export function markReviewItem(
  projectId: string,
  runId: string,
  reviewId: string,
  body: { item_id: string; note: string; suggestion?: string },
): Promise<ReviewRecord> {
  return apiPost(
    `${runPath(projectId, runId)}/reviews/${encodeURIComponent(
      reviewId,
    )}/marks`,
    body,
  );
}

export function unmarkReviewItem(
  projectId: string,
  runId: string,
  reviewId: string,
  itemId: string,
): Promise<ReviewRecord> {
  return apiDelete(
    `${runPath(projectId, runId)}/reviews/${encodeURIComponent(
      reviewId,
    )}/marks/${encodeURIComponent(itemId)}`,
  );
}

export function submitReview(
  projectId: string,
  runId: string,
  reviewId: string,
): Promise<{ ok: boolean; review: ReviewRecord; notified?: boolean }> {
  return apiPost(
    `${runPath(projectId, runId)}/reviews/${encodeURIComponent(
      reviewId,
    )}/submit`,
    {},
  );
}

export function getProjectHitl(
  projectId: string,
): Promise<{ config: HitlConfig; exists: boolean; path: string }> {
  return apiGet(`/api/projects/${encodeURIComponent(projectId)}/hitl`);
}

export function setProjectHitl(
  projectId: string,
  config: Partial<HitlConfig>,
): Promise<{ config: HitlConfig }> {
  return apiPut(`/api/projects/${encodeURIComponent(projectId)}/hitl`, config);
}

export function getArtifacts(
  projectId: string,
  runId: string,
): Promise<{ items: ArtifactEntry[] }> {
  return apiGet(`${runPath(projectId, runId)}/artifacts`);
}

export function getArtifact<T>(
  projectId: string,
  runId: string,
  key: string,
): Promise<{ key: string; artifactType: string; data: T }> {
  const keyPath = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return apiGet(`${runPath(projectId, runId)}/artifacts/${keyPath}`);
}

export function getRequirements(
  projectId: string,
  runId: string,
): Promise<{ kind: 'requirements'; items: RequirementView[] }> {
  return apiGet(`${runPath(projectId, runId)}/views/requirements`);
}

export function getStrategy(
  projectId: string,
  runId: string,
): Promise<{ kind: 'strategy'; strategy: StrategyView }> {
  return apiGet(`${runPath(projectId, runId)}/views/strategy`);
}

export function getTestPoints(
  projectId: string,
  runId: string,
): Promise<{ kind: 'test_points'; items: TestPointView[] }> {
  return apiGet(`${runPath(projectId, runId)}/views/test-points`);
}

export function getTestCases(
  projectId: string,
  runId: string,
): Promise<{ kind: 'test_cases'; items: TestCaseView[] }> {
  return apiGet(`${runPath(projectId, runId)}/views/test-cases`);
}

export function getTree(
  projectId: string,
  runId: string,
  type: 'test_points' | 'test_cases',
): Promise<TreeResponse> {
  return apiGet(
    `${runPath(projectId, runId)}/tree?type=${encodeURIComponent(type)}`,
  );
}

export function getEvents(
  projectId: string,
  runId: string,
  after = 0,
): Promise<{ events: RunEvent[]; nextOffset: number }> {
  return apiGet(
    `${runPath(projectId, runId)}/events?after=${encodeURIComponent(String(after))}`,
  );
}

export function getLogs(
  projectId: string,
  runId: string,
  options: { phase?: string; limit?: number } = {},
): Promise<{ events: RunEvent[] }> {
  const params = new URLSearchParams();
  if (options.phase) {
    params.set('phase', options.phase);
  }
  if (options.limit !== undefined) {
    params.set('limit', String(options.limit));
  }
  const query = params.toString();
  return apiGet(
    `${runPath(projectId, runId)}/logs${query ? `?${query}` : ''}`,
  );
}

export function getCapabilities(): Promise<CapabilitiesView> {
  return apiGet('/api/capabilities');
}

export function getRules(): Promise<{ items: RuleView[] }> {
  return apiGet('/api/rules');
}

export function getRule(id: string): Promise<RuleView> {
  return apiGet(`/api/rules/${encodeURIComponent(id)}`);
}

export function getEffectiveRules(): Promise<{
  selected: RuleView[];
  conflicts: string[];
}> {
  return apiGet('/api/rules/effective');
}

export function getRuleConflicts(): Promise<{ conflicts: string[] }> {
  return apiGet('/api/rules/conflicts');
}

export function saveRule(request: RuleSaveRequest): Promise<RuleSaveResult> {
  return apiPost('/api/rules', request);
}

export function setRuleEnabled(
  id: string,
  enabled: boolean,
): Promise<RuleSaveResult> {
  return apiPost(`/api/rules/${encodeURIComponent(id)}/enabled`, { enabled });
}

export function getSettings(): Promise<SettingsView> {
  return apiGet('/api/settings');
}

export function getAuthMe(): Promise<AuthMeView> {
  return apiGet('/api/auth/me');
}

export function logout(): Promise<{ ok: true }> {
  return apiPost('/api/auth/logout', {});
}

export function getWorkbench(): Promise<WorkbenchView> {
  return apiGet('/api/workbench');
}

export function getProductOverview(): Promise<ProductOverview> {
  return apiGet('/api/product/overview');
}

export function getProductRequirements(): Promise<{
  items: RequirementSummary[];
}> {
  return apiGet('/api/product/requirements');
}

export function getProductRequirement(
  path: string,
): Promise<RequirementDetail> {
  return apiGet(
    `/api/product/requirement?${new URLSearchParams({ path }).toString()}`,
  );
}

export function getProductCases(
  requirement?: string,
): Promise<{ items: ProductCaseSummary[]; warnings: string[] }> {
  const params = new URLSearchParams();
  if (requirement) {
    params.set('requirement', requirement);
  }
  const query = params.toString();
  return apiGet(`/api/product/cases${query ? `?${query}` : ''}`);
}

export function getProductCase(
  requirement: string,
  file: string,
  id: string,
): Promise<ProductCaseDetail> {
  const params = new URLSearchParams({ requirement, file, id });
  return apiGet(`/api/product/case?${params.toString()}`);
}

export function getProductScript(
  requirement: string,
  file: string,
): Promise<ProductScriptView> {
  const params = new URLSearchParams({ requirement, file });
  return apiGet(`/api/product/script?${params.toString()}`);
}

export function getProductFile(
  kind: ProductFileKind,
  path: string,
): Promise<ProductFileView> {
  const params = new URLSearchParams({ kind, path });
  return apiGet(`/api/product/file?${params.toString()}`);
}
