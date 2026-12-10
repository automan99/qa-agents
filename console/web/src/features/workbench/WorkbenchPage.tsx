import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  Code2,
  FileText,
  RotateCw,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { getWorkbench } from '../../api/endpoints';
import type { HealthItem, InboxItem } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { statusLabel, statusTone } from '../run/status';

const KIND_UNIT: Record<InboxItem['kind'], string> = {
  review: '条',
  decision: '项',
  gate: '项',
};

function formatRelative(value: string | null): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const two = (input: number) => String(input).padStart(2, '0');
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}`;

  if (diff < 0) {
    return clock;
  }
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );
  const startOfDate = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  );
  const days = Math.round(
    (startOfToday.getTime() - startOfDate.getTime()) / day,
  );
  if (days === 0) {
    if (diff < minute) {
      return '刚刚';
    }
    if (diff < hour) {
      return `${Math.floor(diff / minute)} 分钟前`;
    }
    return `${Math.floor(diff / hour)} 小时前`;
  }
  if (days === 1) {
    return `昨天 ${clock}`;
  }
  if (days < 7) {
    return `${days} 天前`;
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${clock}`;
  }
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 ${clock}`;
}

function runHref(projectId: string, runId: string): string {
  return `/runs/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载工作台失败';
}

function Section({
  title,
  sub,
  children,
}: {
  title: ReactNode;
  sub: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)]">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-[18px] py-3.5">
        <h2 className="text-[14px] font-semibold tracking-[-0.01em]">
          {title}
        </h2>
        <span className="text-[11.5px] text-[var(--text-muted)]">{sub}</span>
      </div>
      {children}
    </section>
  );
}

function EmptyRow({ children }: { children: ReactNode }) {
  return (
    <div className="px-[18px] py-4 text-[12px] text-[var(--text-muted)]">
      {children}
    </div>
  );
}

const TONE_ICON: Record<InboxItem['tone'], string> = {
  warning: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  accent: 'bg-[var(--accent-soft)] text-[var(--accent-ink)]',
  danger: 'bg-[var(--danger-soft)] text-[var(--danger)]',
};

function InboxIcon({
  kind,
  tone,
}: {
  kind: InboxItem['kind'];
  tone: InboxItem['tone'];
}) {
  const Icon = kind === 'review' ? FileText : AlertTriangle;
  return (
    <span
      className={`grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[9px] ${TONE_ICON[tone]}`}
    >
      <Icon aria-hidden="true" size={15} strokeWidth={1.8} />
    </span>
  );
}

function HealthIcon({ item }: { item: HealthItem }) {
  const neutral = item.kind === 'unlinked_scripts';
  const Icon = neutral ? Code2 : AlertTriangle;
  return (
    <span
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-[9px] ${
        neutral
          ? 'bg-[var(--neutral-soft)] text-[var(--neutral)]'
          : 'bg-[var(--warning-soft)] text-[var(--warning)]'
      }`}
    >
      <Icon aria-hidden="true" size={14} strokeWidth={1.8} />
    </span>
  );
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
    return <EmptyRow>工作台数据不可用</EmptyRow>;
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
          <button
            type="button"
            onClick={() => {
              void query.refetch();
            }}
            className="inline-flex h-[34px] items-center gap-1.5 rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface)] px-[13px] text-[12.5px] font-medium transition-colors hover:bg-[var(--surface-muted)]"
          >
            <RotateCw aria-hidden="true" size={14} strokeWidth={1.8} />
            刷新
          </button>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3"
          >
            <p className="text-[22px] font-semibold leading-[1.1] tracking-[-0.03em]">
              {stat.value}
            </p>
            <p className="mt-[3px] text-[11px] text-[var(--text-muted)]">
              {stat.label}
            </p>
          </div>
        ))}
      </div>

      {data.warnings.length > 0 ? (
        <p
          role="note"
          className="mb-4 rounded-[10px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--warning)]"
        >
          {data.warnings.join('；')}
        </p>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(300px,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section title="等你处理" sub="按阻塞程度排序">
            {data.inbox.length === 0 ? (
              <EmptyRow>
                <span>当前没有需要你处理的事项</span>
                <span aria-hidden="true" className="mx-2 text-[var(--text-faint)]">
                  ·
                </span>
                <Link
                  to="/runs"
                  className="font-medium text-[var(--accent)] hover:underline"
                >
                  查看进行中运行
                </Link>
              </EmptyRow>
            ) : (
              <Paginated
                items={data.inbox}
                renderItems={(pageItems) =>
                  pageItems.map((item) => (
                    <Link
                      key={item.id}
                      to={item.href}
                      className="flex items-start gap-3 border-b border-[var(--border)] px-[18px] py-[13px] transition-colors last:border-b-0 hover:bg-[var(--surface-muted)]"
                    >
                      <InboxIcon kind={item.kind} tone={item.tone} />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium">
                          {item.reason}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                          {item.projectId} · {item.runId}
                          {item.phase ? ` · ${item.phase}` : ''} ·{' '}
                          {formatRelative(item.updatedAt)}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 pt-0.5">
                        <Badge tone={item.tone}>
                          {item.count} {KIND_UNIT[item.kind]}
                        </Badge>
                        <ArrowRight
                          aria-hidden="true"
                          size={14}
                          strokeWidth={1.8}
                          className="text-[var(--text-faint)]"
                        />
                      </div>
                    </Link>
                  ))
                }
              />
            )}
          </Section>

          <Section title="进行中" sub={`${data.counts.running} 个运行`}>
            {data.running.length === 0 ? (
              <EmptyRow>暂无进行中的运行</EmptyRow>
            ) : (
              <Paginated
                items={data.running}
                renderItems={(pageRuns) =>
                  pageRuns.map((run) => {
                    const total = run.progress.totalModules;
                    const finished = run.progress.finishedModules;
                    const percent =
                      total > 0 ? Math.min(100, (finished / total) * 100) : 0;
                    const blocked =
                      run.state === 'blocked' || run.state === 'failed';
                    return (
                  <Link
                    key={`${run.projectId}/${run.runId}`}
                    to={runHref(run.projectId, run.runId)}
                    className="flex items-center gap-3 border-b border-[var(--border)] px-[18px] py-3 transition-colors last:border-b-0 hover:bg-[var(--surface-muted)]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11.5px] font-medium">
                          {run.runId}
                        </span>
                        <Badge tone={statusTone(run.state)}>
                          {statusLabel(run.state)}
                        </Badge>
                      </div>
                      <div className="mt-[3px] text-[11.5px] text-[var(--text-muted)]">
                        {run.projectId} · {run.currentPhase ?? run.dag} · 最近更新{' '}
                        {formatRelative(run.lastEventAt)}
                      </div>
                    </div>
                    <div className="w-[120px] shrink-0">
                      <div className="h-1 overflow-hidden rounded-full bg-[var(--track)]">
                        <div
                          className={`h-full rounded-full ${
                            blocked
                              ? 'bg-[var(--warning)]'
                              : 'bg-[var(--accent)]'
                          }`}
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </div>
                    <div className="shrink-0 whitespace-nowrap text-[11px] text-[var(--text-muted)]">
                      {total > 0 ? `${finished} / ${total} 模块` : '状态未知'}
                    </div>
                  </Link>
                    );
                  })
                }
              />
            )}
          </Section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Section title="最近完成" sub={`${data.counts.completed} 个运行`}>
            {data.completed.length === 0 ? (
              <EmptyRow>暂无已完成的运行</EmptyRow>
            ) : (
              <Paginated
                items={data.completed}
                renderItems={(pageRuns) =>
                  pageRuns.map((run) => (
                    <div
                      key={`${run.projectId}/${run.runId}`}
                      className="flex items-center gap-3 border-b border-[var(--border)] px-[18px] py-3 transition-colors last:border-b-0 hover:bg-[var(--surface-muted)]"
                    >
                      <Link
                        to={runHref(run.projectId, run.runId)}
                        className="min-w-0 flex-1"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11.5px] font-medium">
                            {run.runId}
                          </span>
                          <Badge tone="success">已完成</Badge>
                        </div>
                        <div className="mt-[3px] text-[11.5px] text-[var(--text-muted)]">
                          {run.projectId} · {run.dag} ·{' '}
                          {formatRelative(run.completedAt)}
                        </div>
                      </Link>
                      {run.hasReport ? (
                        <Link
                          to={`${runHref(run.projectId, run.runId)}/report`}
                          className="shrink-0 whitespace-nowrap text-[11px] font-medium text-[var(--accent)] hover:underline"
                        >
                          报告
                        </Link>
                      ) : null}
                      <ArrowRight
                        aria-hidden="true"
                        size={14}
                        strokeWidth={1.8}
                        className="shrink-0 text-[var(--text-faint)]"
                      />
                    </div>
                  ))
                }
              />
            )}
          </Section>

          <Section title="仓库健康" sub="根目录">
            {data.health.items.length === 0 ? (
              <EmptyRow>仓库没有明显异常</EmptyRow>
            ) : (
              <Paginated
                items={data.health.items}
                renderItems={(pageItems) =>
                  pageItems.map((item) => (
                    <Link
                      key={item.id}
                      to={item.href}
                      className="flex items-center gap-3 border-b border-[var(--border)] px-[18px] py-3 transition-colors last:border-b-0 hover:bg-[var(--surface-muted)]"
                    >
                      <HealthIcon item={item} />
                      <div className="min-w-0 flex-1">
                        <div className="text-[12.5px] font-medium">
                          {item.label}
                        </div>
                        {item.detail ? (
                          <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                            {item.detail}
                          </div>
                        ) : null}
                      </div>
                      <ArrowRight
                        aria-hidden="true"
                        size={14}
                        strokeWidth={1.8}
                        className="shrink-0 text-[var(--text-faint)]"
                      />
                    </Link>
                  ))
                }
              />
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}
