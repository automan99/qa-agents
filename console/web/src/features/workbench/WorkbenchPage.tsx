import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getWorkbench } from '../../api/endpoints';
import type { InboxItem } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { statusLabel, statusTone } from '../run/status';

const KIND_LABEL: Record<InboxItem['kind'], string> = {
  review: '评审',
  decision: '决策',
  gate: '门禁',
};

function formatTime(value: string | null): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { hour12: false });
}

function runHref(projectId: string, runId: string): string {
  return `/runs/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载工作台失败';
}

export function WorkbenchPage() {
  const query = useQuery({
    queryKey: ['workbench'],
    queryFn: getWorkbench,
    staleTime: 5_000,
  });

  if (query.isPending) {
    return <Spinner label="加载工作台" />;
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
  const data = query.data;
  if (!data) {
    return <EmptyState title="工作台数据不可用" />;
  }

  const stats = [
    { label: '等你处理', value: data.counts.pending },
    { label: '进行中', value: data.counts.running },
    { label: '已完成', value: data.counts.completed },
    { label: '未提交文件', value: data.counts.uncommitted },
  ];

  return (
    <div className="min-w-0">
      <PageHeader
        title="工作台"
        description={`${data.counts.pending} 件事在等你，${data.counts.running} 个运行进行中，${data.counts.completed} 个已完成。先处理阻塞交付的事项。`}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void query.refetch();
            }}
          >
            刷新
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
          >
            <p className="text-[12px] text-[var(--text-muted)]">{stat.label}</p>
            <p className="mt-1 text-[24px] font-semibold leading-none">
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {data.warnings.length > 0 ? (
        <p
          role="note"
          className="mt-4 rounded-[10px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3 py-2 text-[12px] text-[var(--warning)]"
        >
          {data.warnings.join('；')}
        </p>
      ) : null}

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card
            title="等你处理"
            actions={
              <Badge
                tone={data.counts.pending > 0 ? 'warning' : 'neutral'}
              >
                {data.counts.pending}
              </Badge>
            }
          >
            {data.inbox.length === 0 ? (
              <EmptyState
                title="当前没有需要你处理的事项"
                action={
                  <Link
                    to="/runs"
                    className="text-sm font-medium text-[var(--accent)] hover:underline"
                  >
                    查看进行中运行
                  </Link>
                }
              />
            ) : (
              <ul className="flex flex-col gap-1">
                {data.inbox.map((item) => (
                  <li key={item.id}>
                    <Link
                      to={item.href}
                      className="flex items-start justify-between gap-3 rounded-[10px] px-3 py-2.5 transition-colors hover:bg-[var(--surface-muted)]"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={item.tone}>
                            {KIND_LABEL[item.kind]}
                          </Badge>
                          <span className="text-[13px] font-medium">
                            {item.reason}
                          </span>
                        </div>
                        <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                          {item.projectId} · {item.runId}
                          {item.phase ? ` · ${item.phase}` : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Badge tone={item.tone}>{item.count}</Badge>
                        <span
                          aria-hidden="true"
                          className="text-[var(--text-faint)]"
                        >
                          →
                        </span>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card
            title="进行中"
            actions={<Badge>{data.counts.running} 个运行</Badge>}
          >
            {data.running.length === 0 ? (
              <EmptyState title="暂无进行中的运行" />
            ) : (
              <ul className="flex flex-col gap-1">
                {data.running.map((run) => {
                  const total = run.progress.totalModules;
                  const finished = run.progress.finishedModules;
                  const percent =
                    total > 0 ? Math.min(100, (finished / total) * 100) : 0;
                  return (
                    <li key={`${run.projectId}/${run.runId}`}>
                      <Link
                        to={runHref(run.projectId, run.runId)}
                        className="block rounded-[10px] px-3 py-2.5 transition-colors hover:bg-[var(--surface-muted)]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[12.5px] font-medium">
                            {run.runId}
                          </span>
                          <Badge tone={statusTone(run.state)}>
                            {statusLabel(run.state)}
                          </Badge>
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                          {run.projectId} · {run.dag}
                          {run.currentPhase ? ` · ${run.currentPhase}` : ''}
                        </p>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--track)]">
                            <div
                              className="h-full rounded-full bg-[var(--accent)]"
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                          <span className="text-[10.5px] text-[var(--text-faint)]">
                            {total > 0 ? `${finished}/${total}` : '状态未知'}
                          </span>
                        </div>
                        <p className="mt-1 text-[10.5px] text-[var(--text-faint)]">
                          最近事件 {formatTime(run.lastEventAt)}
                        </p>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card
            title="最近完成"
            actions={<Badge>{data.counts.completed} 个运行</Badge>}
          >
            {data.completed.length === 0 ? (
              <EmptyState title="暂无已完成的运行" />
            ) : (
              <ul className="flex flex-col gap-1">
                {data.completed.map((run) => (
                  <li key={`${run.projectId}/${run.runId}`}>
                    <Link
                      to={runHref(run.projectId, run.runId)}
                      className="block rounded-[10px] px-3 py-2.5 transition-colors hover:bg-[var(--surface-muted)]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[12.5px] font-medium">
                          {run.runId}
                        </span>
                        <Badge tone={statusTone(run.state)}>
                          {statusLabel(run.state)}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                        {run.projectId} · {run.dag} · {formatTime(run.completedAt)}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card
            title="仓库健康"
            actions={
              <span className="text-[11px] text-[var(--text-faint)]">
                根目录
              </span>
            }
          >
            {data.health.items.length === 0 ? (
              <EmptyState title="仓库没有明显异常" />
            ) : (
              <ul className="flex flex-col gap-1">
                {data.health.items.map((item) => (
                  <li key={item.id}>
                    <Link
                      to={item.href}
                      className="flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5 text-[12.5px] transition-colors hover:bg-[var(--surface-muted)]"
                    >
                      <span>{item.label}</span>
                      <span className="shrink-0 text-[var(--text-faint)]">
                        →
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
