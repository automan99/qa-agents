import { Link } from 'react-router-dom';
import type {
  ReviewSummary,
  RunOverviewView as RunOverviewData,
  RunStatus,
} from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { DecisionsPanel } from './DecisionsPanel';
import {
  formatTime,
  gateIds,
  gateStatusLabel,
} from './status';

export interface RunOverviewViewProps {
  status: RunStatus;
  overview?: RunOverviewData;
  basePath?: string;
  loading?: boolean;
  error?: string | null;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
      <p className="text-[11px] text-[var(--text-muted)]">{label}</p>
      <p className="mt-0.5 text-lg font-semibold">{value}</p>
    </div>
  );
}

function GateChips({ status }: { status: RunStatus }) {
  const ids = gateIds(status);
  if (ids.length === 0) {
    return <span className="text-xs text-[var(--text-muted)]">暂无门禁信息</span>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {ids.map((id) => {
        const raw = status.gates?.[id];
        return (
          <span
            key={id}
            className="rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]"
          >
            {id} {gateStatusLabel(raw)}
          </span>
        );
      })}
    </div>
  );
}

function CurrentStageCard({
  status,
  basePath,
}: {
  status: RunStatus;
  basePath: string;
}) {
  const progress = status.progress;
  const total = progress?.total_modules ?? 0;
  const finished = progress?.finished_modules ?? 0;
  const phase = status.current_phase;

  return (
    <Card
      title="当前阶段"
      actions={
        <div className="flex items-center gap-2">
          <Badge tone="accent">{phase ?? '无活动阶段'}</Badge>
          <Link
            to={`${basePath}/gates`}
            className="inline-flex h-8 items-center rounded-full border border-[var(--border)] px-3 text-[12px] text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            门禁明细
          </Link>
        </div>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="text-[11px] text-[var(--text-muted)]">模块进度</p>
          <p className="mt-0.5 text-2xl font-semibold tracking-[-0.02em]">
            {total > 0 ? `${finished}/${total}` : '状态未知'}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-[var(--text-muted)]">最近事件</p>
          <p className="mt-1 text-sm">
            {status.last_event_at
              ? formatTime(status.last_event_at)
              : '状态未知'}
          </p>
        </div>
      </div>
      {total > 0 ? (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
          <div
            className="h-full rounded-full bg-[var(--accent)]"
            style={{ width: `${Math.min(100, (finished / total) * 100)}%` }}
          />
        </div>
      ) : null}
      <div className="mt-4">
        <GateChips status={status} />
      </div>
    </Card>
  );
}

function ExecutionCard({
  overview,
  loading,
  error,
}: {
  overview?: RunOverviewData;
  loading?: boolean;
  error?: string | null;
}) {
  if (error) {
    return (
      <Card title="执行与报告">
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      </Card>
    );
  }
  if (loading) {
    return (
      <Card title="执行与报告">
        <Spinner label="加载运行概览" />
      </Card>
    );
  }
  const execution = overview?.execution;
  if (!execution) {
    return (
      <Card
        title="执行与报告"
        actions={<Badge tone="neutral">无报告</Badge>}
      >
        <p className="text-sm text-[var(--text-muted)]">
          本次运行还没有执行报告
        </p>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          自动化代码产出并执行后，报告会出现在这里。
        </p>
      </Card>
    );
  }

  return (
    <Card
      title="执行与报告"
      actions={
        <Badge tone={execution.failed > 0 ? 'warning' : 'success'}>
          {execution.failed > 0 ? '部分通过' : '全部通过'}
        </Badge>
      }
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="通过率" value={`${execution.passRate}%`} />
        <Stat label="执行用例" value={String(execution.total)} />
        <Stat label="失败" value={String(execution.failed)} />
        <Stat
          label="执行覆盖"
          value={
            execution.coverageRate === null
              ? '—'
              : `${execution.coverageRate}%`
          }
        />
      </div>

      {execution.modules.length > 0 ? (
        <Paginated
          items={execution.modules}
          renderItems={(pageItems) => (
            <div className="mt-4 space-y-2">
              {pageItems.map((item) => {
                const passRate =
                  item.total > 0 ? (item.passed / item.total) * 100 : 0;
                const failRate =
                  item.total > 0 ? (item.failed / item.total) * 100 : 0;
                return (
                  <div
                    key={item.name}
                    className="flex items-center gap-2 text-xs"
                  >
                    <span className="w-24 shrink-0 truncate text-[var(--text-muted)]">
                      {item.name}
                    </span>
                    <span className="flex h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                      <i
                        className="h-full bg-[var(--success)]"
                        style={{ width: `${passRate}%` }}
                      />
                      <i
                        className="h-full bg-[var(--danger)]"
                        style={{ width: `${failRate}%` }}
                      />
                    </span>
                    <span className="w-20 shrink-0 text-right text-[var(--text-muted)]">
                      {item.passed}/{item.total} 通过
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        />
      ) : null}

      {execution.failures.length > 0 ? (
        <Paginated
          items={execution.failures}
          renderItems={(pageItems) => (
            <ul className="mt-4 space-y-1.5">
              {pageItems.map((failure) => (
                <li
                  key={`${failure.caseId}-${failure.message ?? ''}`}
                  className="flex min-w-0 flex-wrap items-baseline gap-2 text-xs"
                >
                  <span className="font-mono text-[var(--danger)]">
                    {failure.caseId}
                  </span>
                  <span className="min-w-0 break-words text-[var(--text-muted)]">
                    {failure.message ?? '—'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        />
      ) : null}

      {execution.reportPaths.length > 0 ? (
        <Paginated
          items={execution.reportPaths}
          renderItems={(pageItems) => (
            <div className="mt-4 space-y-1 border-t border-[var(--border)] pt-3">
              {pageItems.map((path) => (
                <p
                  key={path}
                  className="break-all font-mono text-[11px] text-[var(--text-muted)]"
                >
                  {path}
                </p>
              ))}
            </div>
          )}
        />
      ) : null}
    </Card>
  );
}

function casesReviewState(
  status: RunStatus,
  caseTotal: number | null,
): {
  marked: number;
  pending: number;
  confirmed: number;
  hasReview: boolean;
} {
  const byId = new Map<string, ReviewSummary>();
  for (const review of [
    ...(status.pending_reviews ?? []),
    ...(status.reviews ?? []),
  ]) {
    if (review.stage === 'cases') {
      byId.set(review.review_id, review);
    }
  }
  const summaries = [...byId.values()];
  if (summaries.length === 0) {
    return { marked: 0, pending: 0, confirmed: 0, hasReview: false };
  }
  const active =
    summaries.find(
      (review) =>
        review.status === 'open' || review.status === 'changes_requested',
    ) ?? summaries[0];
  const total = caseTotal ?? 0;
  const marked = active.mark_count ?? 0;
  const approved = summaries.some((review) => review.status === 'approved');
  const confirmed = approved ? total : 0;
  return {
    marked,
    pending: approved ? 0 : Math.max(0, total - marked),
    confirmed,
    hasReview: true,
  };
}

function ArtifactSummaryCard({
  status,
  overview,
  basePath,
}: {
  status: RunStatus;
  overview?: RunOverviewData;
  basePath: string;
}) {
  const points = overview?.testPoints;
  const caseTotal = overview?.testCaseCount ?? null;
  const reviews = casesReviewState(status, caseTotal);
  const pendingReviews = (status.pending_reviews ?? []).length;

  return (
    <Card
      title="产物审核"
      actions={
        <div className="flex items-center gap-2">
          <Link
            to={`${basePath}/artifacts`}
            className="inline-flex h-8 items-center rounded-full border border-[var(--border)] px-3 text-[12px] text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            查看产物树
          </Link>
          {pendingReviews > 0 ? (
            <Link
              to={`${basePath}/review`}
              className="inline-flex h-8 items-center rounded-full bg-[var(--accent)] px-3 text-[12px] font-medium text-white"
            >
              去评审（{pendingReviews}）
            </Link>
          ) : null}
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span>测试点</span>
            <span className="font-mono text-[var(--text-muted)]">
              {points ? `${points.total} 条` : '—'}
            </span>
          </div>
          {points ? (
            <>
              <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                <i
                  className="h-full bg-[var(--success)]"
                  style={{
                    width: `${
                      points.total > 0
                        ? (points.covered / points.total) * 100
                        : 0
                    }%`,
                  }}
                />
                <i
                  className="h-full bg-[var(--neutral)]"
                  style={{
                    width: `${
                      points.total > 0
                        ? (points.notApplicable / points.total) * 100
                        : 0
                    }%`,
                  }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                已覆盖 {points.covered} · 不适用 {points.notApplicable} · 未覆盖{' '}
                {points.uncovered}
              </p>
            </>
          ) : (
            <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">—</p>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span>用例</span>
            <span className="font-mono text-[var(--text-muted)]">
              {caseTotal === null ? '—' : `${caseTotal} 条`}
            </span>
          </div>
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">
            {reviews.hasReview
              ? `待评审 ${reviews.pending} · 已标问题 ${reviews.marked} · 已确认 ${reviews.confirmed}`
              : '—'}
          </p>
        </div>
      </div>
    </Card>
  );
}

export function RunOverviewView({
  status,
  overview,
  basePath = '',
  loading = false,
  error = null,
}: RunOverviewViewProps) {
  const warnings = overview?.warnings ?? [];
  return (
    <div className="space-y-4">
      {warnings.length > 0 ? (
        <div
          role="status"
          className="rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-3 text-sm"
        >
          <p className="font-medium">运行概览有 {warnings.length} 条警告</p>
          <Paginated
            items={warnings}
            renderItems={(pageItems) => (
              <ul className="mt-1 space-y-1 text-xs">
                {pageItems.map((warning) => (
                  <li key={warning} className="break-words">
                    {warning}
                  </li>
                ))}
              </ul>
            )}
          />
        </div>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <CurrentStageCard status={status} basePath={basePath} />
          <ExecutionCard
            overview={overview}
            loading={loading}
            error={error}
          />
        </div>
        <div className="space-y-4">
          <ArtifactSummaryCard
            status={status}
            overview={overview}
            basePath={basePath}
          />
          <DecisionsPanel status={status} />
        </div>
      </div>
    </div>
  );
}
