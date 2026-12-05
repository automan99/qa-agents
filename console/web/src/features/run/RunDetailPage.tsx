import { useQuery } from '@tanstack/react-query';
import { Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getRun } from '../../api/endpoints';
import { ArtifactsPanel } from '../artifacts';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { Tabs } from '../../ui/Tabs';
import { RunAgentsView } from './RunAgentsView';
import { RunLogsView } from './RunLogsView';
import { RunReviewView } from './RunReviewView';
import { RunStageView } from './RunStageView';
import { formatTime, statusLabel, statusTone } from './status';
import { useDecisionEvents } from './useDecisionEvents';
import { useReviewEvents } from './useReviewEvents';

const TAB_IDS = ['stage', 'review', 'agents', 'artifacts', 'logs'];

const BASE_TABS = [
  { id: 'stage', label: '阶段' },
  { id: 'agents', label: '代理' },
  { id: 'artifacts', label: '产物' },
  { id: 'logs', label: '日志' },
];

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '加载运行详情失败';
}

export function RunDetailPage() {
  const { projectId = '', runId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ['run', projectId, runId],
    queryFn: () => getRun(projectId, runId),
    enabled: Boolean(projectId && runId),
  });
  useDecisionEvents(projectId, runId);
  useReviewEvents(projectId, runId);

  if (!projectId || !runId) {
    return <ErrorState message="缺少运行参数，请从运行列表进入。" />;
  }

  if (query.isLoading) {
    return <Spinner label="加载运行详情" />;
  }

  if (query.isError) {
    return (
      <ErrorState
        message={errorMessage(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const status = query.data;

  if (!status) {
    return (
      <EmptyState
        title="运行不存在"
        description="请返回运行列表并重新选择。"
      />
    );
  }

  const basePath = `/runs/${encodeURIComponent(projectId)}/${encodeURIComponent(
    runId,
  )}`;
  const rest = location.pathname.startsWith(basePath)
    ? location.pathname.slice(basePath.length)
    : '';
  const segment = rest.split('/').filter(Boolean)[0] ?? 'stage';
  const activeTab = TAB_IDS.includes(segment) ? segment : 'stage';

  const hitl = status.hitl;
  const hitlEnabled = Boolean(
    hitl &&
      (hitl.requirement ||
        hitl.strategy ||
        hitl.test_points ||
        hitl.cases),
  );
  const pendingReviews = status.pending_reviews?.length ?? 0;
  const showReviewTab = hitlEnabled || (status.reviews?.length ?? 0) > 0;
  const tabs = showReviewTab
    ? [
        BASE_TABS[0],
        {
          id: 'review',
          label: pendingReviews > 0 ? `评审 ${pendingReviews}` : '评审',
        },
        ...BASE_TABS.slice(1),
      ]
    : BASE_TABS;

  return (
    <div className="min-w-0">
      <PageHeader
        title={status.run_id || runId}
        description={
          <span className="break-words">
            项目：{status.project_id || projectId} · DAG：{status.dag || '—'} ·
            最近更新：{formatTime(status.last_event_at)}
          </span>
        }
        actions={
          <Badge tone={statusTone(status.state)}>
            {statusLabel(status.state)}
          </Badge>
        }
      />

      <Tabs
        tabs={tabs}
        value={activeTab}
        onChange={(id) => navigate(`${basePath}/${id}`)}
      />

      <div className="mt-4 min-w-0">
        <Routes>
          <Route index element={<RunStageView status={status} />} />
          <Route path="stage" element={<RunStageView status={status} />} />
          <Route
            path="review"
            element={
              <RunReviewView projectId={projectId} runId={runId} />
            }
          />
          <Route
            path="agents"
            element={
              <RunAgentsView projectId={projectId} runId={runId} />
            }
          />
          <Route
            path="artifacts"
            element={
              <ArtifactsPanel projectId={projectId} runId={runId} />
            }
          />
          <Route
            path="logs"
            element={<RunLogsView projectId={projectId} runId={runId} />}
          />
          <Route
            path="*"
            element={
              <EmptyState
                title="未知视图"
                description="请从上方选项卡选择视图。"
              />
            }
          />
        </Routes>
      </div>
    </div>
  );
}
