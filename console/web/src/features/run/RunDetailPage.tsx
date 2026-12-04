import { useQuery } from '@tanstack/react-query';
import { Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getRun } from '../../api/endpoints';
import type { RunStatus } from '../../api/types';
import { ArtifactsPanel } from '../artifacts';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { Tabs } from '../../ui/Tabs';
import { formatTime, statusLabel, statusTone } from './status';

const TAB_IDS = ['stage', 'agents', 'artifacts', 'logs'];

const TABS = [
  { id: 'stage', label: '阶段' },
  { id: 'agents', label: '代理' },
  { id: 'artifacts', label: '产物' },
  { id: 'logs', label: '日志' },
];

function StagePlaceholder({ status }: { status: RunStatus }) {
  return (
    <p className="text-sm text-[var(--text-muted)]">
      当前阶段：{status.current_phase ?? '无活动阶段'}
    </p>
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

  return (
    <div className="min-w-0">
      <PageHeader
        title={status.run_id}
        description={
          <span className="break-words">
            项目：{status.project_id} · DAG：{status.dag} · 最近更新：
            {formatTime(status.last_event_at)}
          </span>
        }
        actions={
          <Badge tone={statusTone(status.state)}>
            {statusLabel(status.state)}
          </Badge>
        }
      />

      <p className="mb-4 text-sm text-[var(--text-muted)]">
        当前阶段：{status.current_phase ?? '无活动阶段'}
      </p>

      <Tabs
        tabs={TABS}
        value={activeTab}
        onChange={(id) => navigate(`${basePath}/${id}`)}
      />

      <div className="mt-4 min-w-0">
        <Routes>
          <Route index element={<StagePlaceholder status={status} />} />
          <Route path="stage" element={<StagePlaceholder status={status} />} />
          <Route path="agents" element={<EmptyState title="代理视图尚未实现" />} />
          <Route
            path="artifacts"
            element={
              <ArtifactsPanel projectId={projectId} runId={runId} />
            }
          />
          <Route path="logs" element={<EmptyState title="日志视图尚未实现" />} />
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
