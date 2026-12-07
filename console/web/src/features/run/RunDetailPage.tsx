import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import {
  getCapabilities,
  getRun,
  getRunOverview,
} from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { Tabs } from '../../ui/Tabs';
import { copyText } from '../product/copy';
import { RunArtifactsView } from './RunArtifactsView';
import { RunGatesView } from './RunGatesView';
import { RunLogsView } from './RunLogsView';
import { RunOverviewView } from './RunOverviewView';
import { RunReportView } from './RunReportView';
import { RunReviewView } from './RunReviewView';
import { RunWaiversView } from './RunWaiversView';
import { StageRibbon } from './StageRibbon';
import { formatTime, statusLabel, statusTone } from './status';
import { useDecisionEvents } from './useDecisionEvents';
import { useReviewEvents } from './useReviewEvents';

const TAB_IDS = [
  'overview',
  'report',
  'review',
  'artifacts',
  'gates',
  'waivers',
  'logs',
];

function isFailedGate(status: string | undefined): boolean {
  return ['fail', 'failed', 'blocked', 'error'].includes(
    (status ?? '').toLowerCase(),
  );
}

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
  const overviewQuery = useQuery({
    queryKey: ['run-overview', projectId, runId],
    queryFn: () => getRunOverview(projectId, runId),
    enabled: Boolean(projectId && runId),
  });
  const capabilitiesQuery = useQuery({
    queryKey: ['capabilities'],
    queryFn: getCapabilities,
  });
  const [copied, setCopied] = useState(false);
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
  const segment = rest.split('/').filter(Boolean)[0] ?? 'overview';
  if (segment === 'stage' || segment === 'agents') {
    return <Navigate to={`${basePath}/overview`} replace />;
  }
  const activeTab = TAB_IDS.includes(segment) ? segment : 'overview';

  const pendingReviews = status.pending_reviews?.length ?? 0;
  const failedGates = Object.values(status.gates ?? {}).filter(
    isFailedGate,
  ).length;
  const hasWaivers = status.has_waivers === true;
  const tabs = [
    { id: 'overview', label: '概览' },
    { id: 'report', label: '报告' },
    {
      id: 'review',
      label:
        pendingReviews > 0 ? (
          <>
            评审 <Badge tone="warning">{pendingReviews}</Badge>
          </>
        ) : (
          '评审'
        ),
    },
    { id: 'artifacts', label: '产物' },
    {
      id: 'gates',
      label:
        failedGates > 0 ? (
          <>
            门禁 <Badge tone="danger">{failedGates}</Badge>
          </>
        ) : (
          '门禁'
        ),
    },
    ...(hasWaivers ? [{ id: 'waivers', label: '豁免' }] : []),
    { id: 'logs', label: '日志' },
  ];

  const pipeline =
    capabilitiesQuery.data?.pipelines.find(
      (item) => item.id === status.dag,
    ) ?? null;
  const requirement = overviewQuery.data?.requirement ?? null;
  const overviewError = overviewQuery.isError
    ? errorMessage(overviewQuery.error)
    : null;
  const resumeCommand = `继续运行 ${status.run_id}。run 目录：${status.runDir}`;

  async function copyResumeCommand(): Promise<void> {
    const ok = await copyText(resumeCommand);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }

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
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(status.state)}>
              {statusLabel(status.state)}
            </Badge>
            {requirement ? (
              <Link
                to={`/product/requirement?path=${encodeURIComponent(
                  requirement.path,
                )}`}
                className="inline-flex h-9 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--text)] hover:bg-[var(--surface-muted)]"
              >
                打开需求
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => {
                void copyResumeCommand();
              }}
              className="inline-flex h-9 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              {copied ? '已复制' : '复制继续命令'}
            </button>
          </div>
        }
      />

      <StageRibbon status={status} pipeline={pipeline} />

      <Tabs
        tabs={tabs}
        value={activeTab}
        onChange={(id) => navigate(`${basePath}/${id}`)}
      />

      <div className="mt-4 min-w-0">
        <Routes>
          <Route
            index
            element={
              <RunOverviewView
                status={status}
                overview={overviewQuery.data}
                basePath={basePath}
                loading={overviewQuery.isPending}
                error={overviewError}
              />
            }
          />
          <Route
            path="overview"
            element={
              <RunOverviewView
                status={status}
                overview={overviewQuery.data}
                basePath={basePath}
                loading={overviewQuery.isPending}
                error={overviewError}
              />
            }
          />
          <Route
            path="report"
            element={
              <RunReportView
                projectId={projectId}
                runId={runId}
                status={status}
              />
            }
          />
          <Route
            path="review"
            element={
              <RunReviewView projectId={projectId} runId={runId} />
            }
          />
          <Route
            path="artifacts"
            element={
              <RunArtifactsView
                projectId={projectId}
                runId={runId}
                overview={overviewQuery.data}
              />
            }
          />
          <Route
            path="gates"
            element={
              <RunGatesView projectId={projectId} runId={runId} />
            }
          />
          <Route
            path="waivers"
            element={
              <RunWaiversView projectId={projectId} runId={runId} />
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
