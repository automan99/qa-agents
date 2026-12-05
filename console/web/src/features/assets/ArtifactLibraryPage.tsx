import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getRuns } from '../../api/endpoints';
import type { RunListItem } from '../../api/types';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { DataTable } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';

function stateTone(state: string): BadgeTone {
  switch (state.toLowerCase()) {
    case 'completed':
    case 'succeeded':
    case 'passed':
    case 'done':
      return 'success';
    case 'failed':
    case 'error':
    case 'aborted':
      return 'danger';
    case 'running':
    case 'active':
    case 'in_progress':
      return 'accent';
    case 'pending':
    case 'queued':
    case 'waiting':
      return 'warning';
    default:
      return 'neutral';
  }
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { hour12: false });
}

function artifactHref(run: RunListItem): string {
  return `/runs/${encodeURIComponent(run.projectId)}/${encodeURIComponent(
    run.runId,
  )}/artifacts`;
}

const COLUMNS = [
  {
    key: 'runId',
    header: '运行',
    render: (run: RunListItem) => (
      <span className="whitespace-nowrap font-mono text-[11.5px]">
        {run.runId}
      </span>
    ),
  },
  { key: 'projectId', header: '项目' },
  { key: 'dag', header: 'DAG' },
  {
    key: 'state',
    header: '状态',
    render: (run: RunListItem) => (
      <Badge tone={stateTone(run.state)}>{run.state || '未知'}</Badge>
    ),
  },
  {
    key: 'currentPhase',
    header: '当前阶段',
    render: (run: RunListItem) => run.currentPhase ?? '—',
  },
  {
    key: 'updatedAt',
    header: '更新时间',
    render: (run: RunListItem) =>
      run.updatedAt ? formatTime(run.updatedAt) : '—',
  },
  {
    key: 'artifacts',
    header: '产物',
    render: (run: RunListItem) => (
      <Link
        to={artifactHref(run)}
        aria-label={`查看 ${run.runId} 的产物`}
        className="text-sm font-medium text-[var(--accent)] hover:underline"
      >
        查看产物
      </Link>
    ),
  },
];

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载运行列表失败';
}

export function ArtifactLibraryPage() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['runs'],
    queryFn: getRuns,
  });

  return (
    <div>
      <PageHeader
        title="产物库"
        description="选择一个运行，查看其需求、策略、测试点、用例与评审产物。"
      />

      {isPending ? <Spinner /> : null}

      {error ? (
        <ErrorState message={errorMessage(error)} retry={() => void refetch()} />
      ) : null}

      {data ? (
        data.items.length === 0 ? (
          <EmptyState
            title="暂无运行记录"
            description="还没有可浏览的运行，请先创建一次设计运行。"
            action={
              <Link
                to="/runs"
                className="text-sm font-medium text-[var(--accent)] hover:underline"
              >
                查看运行列表
              </Link>
            }
          />
        ) : (
          <DataTable
            columns={COLUMNS}
            rows={data.items}
            getKey={(run) => `${run.projectId}/${run.runId}`}
          />
        )
      ) : null}
    </div>
  );
}
