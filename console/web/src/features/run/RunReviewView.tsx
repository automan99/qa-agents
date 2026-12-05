import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import {
  getReviews,
  getTestCases,
  getTestPoints,
  submitReview,
} from '../../api/endpoints';
import type {
  HitlStage,
  ReviewStatus,
  ReviewView,
  TestCaseView,
  TestPointView,
} from '../../api/types';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Drawer } from '../../ui/Drawer';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage } from '../artifacts/format';
import { ReviewItems } from './ReviewItems';
import type { ReviewItemRow } from './ReviewItems';
import { ReviewMarkDrawer } from './ReviewMarkDrawer';

const STAGE_LABEL: Record<HitlStage, string> = {
  requirement: '需求',
  strategy: '策略',
  test_points: '测试点',
  cases: '用例',
};

const STATUS_LABEL: Record<ReviewStatus, string> = {
  open: '待评审',
  changes_requested: '待返工',
  approved: '已通过',
  cancelled: '已取消',
};

function statusTone(status: ReviewStatus): BadgeTone {
  switch (status) {
    case 'approved':
      return 'success';
    case 'changes_requested':
      return 'warning';
    case 'cancelled':
      return 'neutral';
    default:
      return 'accent';
  }
}

function isActive(review: ReviewView): boolean {
  return review.status === 'open' || review.status === 'changes_requested';
}

function itemCount(review: ReviewView): number {
  return review.targets.reduce((total, target) => total + target.item_count, 0);
}

function shortHash(hash: string | undefined): string {
  if (!hash) {
    return '—';
  }
  return hash.length > 19 ? `${hash.slice(0, 19)}…` : hash;
}

export interface RunReviewViewProps {
  projectId: string;
  runId: string;
}

export function RunReviewView({ projectId, runId }: RunReviewViewProps) {
  const queryClient = useQueryClient();
  const reviewsQuery = useQuery({
    queryKey: ['reviews', projectId, runId],
    queryFn: () => getReviews(projectId, runId),
  });

  const reviews = reviewsQuery.data?.items ?? [];
  const review = reviews.find(isActive) ?? reviews[0] ?? null;
  const stage = review?.stage;
  const isItemStage = stage === 'test_points' || stage === 'cases';

  const itemsQuery = useQuery({
    queryKey: ['review-items', projectId, runId, stage ?? 'none'],
    enabled: Boolean(review && isItemStage),
    queryFn: async (): Promise<{ items: ReviewItemRow[] }> => {
      if (stage === 'test_points') {
        const data = await getTestPoints(projectId, runId);
        return {
          items: data.items.map((point: TestPointView) => ({
            id: point.id,
            title: point.title,
            module: point.module,
            priority: point.priority,
            riskLevel: point.riskLevel,
            kind: 'test_point' as const,
            raw: point,
          })),
        };
      }
      const data = await getTestCases(projectId, runId);
      return {
        items: data.items.map((testCase: TestCaseView) => ({
          id: testCase.caseId,
          title: testCase.title,
          module: testCase.module,
          priority: testCase.priority,
          riskLevel: testCase.riskLevel,
          kind: 'test_case' as const,
          raw: testCase,
        })),
      };
    },
  });

  const [selected, setSelected] = useState<{
    itemId: string;
    problem?: boolean;
  } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);

  if (reviewsQuery.isPending) {
    return <Spinner label="加载评审" />;
  }
  if (reviewsQuery.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(reviewsQuery.error, '评审加载失败')}
        retry={() => {
          void reviewsQuery.refetch();
        }}
      />
    );
  }
  if (!review) {
    return (
      <EmptyState
        title="暂无评审"
        description="该运行没有进行中的评审；阶段门禁通过后会自动出现。"
      />
    );
  }

  const stale = Boolean(review.stale);
  const editable = review.status === 'open' && !stale;
  const marks = review.marks ?? [];
  const rows = itemsQuery.data?.items ?? [];
  const selectedRow = selected
    ? rows.find((item) => item.id === selected.itemId) ?? null
    : null;
  const selectedMark = selected
    ? marks.find((item) => item.item_id === selected.itemId) ?? null
    : null;
  const total = itemCount(review);

  async function submit(): Promise<void> {
    setSubmitting(true);
    setSubmitError(null);
    setSubmitMessage(null);
    try {
      const result = await submitReview(projectId, runId, review.review_id);
      const count = result.review.marks?.length ?? marks.length;
      setSubmitMessage(
        result.review.status === 'approved'
          ? '已确认通过，等待会话继续'
          : `已提交 ${count} 条问题，等待代理返工；新一轮评审会自动出现`,
      );
      setConfirmOpen(false);
      await queryClient.invalidateQueries({
        queryKey: ['reviews', projectId, runId],
      });
      await queryClient.invalidateQueries({
        queryKey: ['run', projectId, runId],
      });
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setSubmitError('评审已在另一处提交，已刷新当前状态');
        await queryClient.invalidateQueries({
          queryKey: ['reviews', projectId, runId],
        });
      } else {
        setSubmitError(
          caught instanceof Error ? caught.message : '提交评审失败',
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <Card
        title={`评审 · ${STAGE_LABEL[review.stage]}（${review.phase}）`}
        actions={
          <Badge tone={statusTone(review.status)}>
            {STATUS_LABEL[review.status]}
          </Badge>
        }
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>第 {review.round} 轮</span>
          <span className="text-[var(--text-muted)]">
            共 {total} 条 · 已标 {marks.length} 条问题
          </span>
        </div>
        <p className="mt-1 break-all font-mono text-xs text-[var(--text-muted)]">
          产物：{review.targets.map((target) => target.artifact).join('、')}
          {' · '}哈希：{shortHash(review.targets[0]?.content_hash)}
        </p>
      </Card>

      {stale ? (
        <div
          role="alert"
          className="rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-3 text-sm"
        >
          产物在评审期间已变更，当前评审已失效；请让代理重新打开评审后再提交。
        </div>
      ) : null}

      {review.status === 'changes_requested' && !submitMessage ? (
        <div className="rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-3 text-sm">
          已提交 {marks.length} 条问题，等待代理返工；新一轮评审会自动出现。
        </div>
      ) : null}

      {review.status === 'approved' && !submitMessage ? (
        <div className="rounded-[var(--radius)] border border-[var(--success)] bg-[var(--success-soft)] px-4 py-3 text-sm">
          已确认通过，等待会话继续。
        </div>
      ) : null}

      {review.status === 'cancelled' ? (
        <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-3 text-sm">
          本轮评审已取消。
        </div>
      ) : null}

      {isItemStage ? (
        itemsQuery.isPending ? (
          <Spinner label="加载评审条目" />
        ) : itemsQuery.isError ? (
          <ErrorState
            message={apiErrorMessage(itemsQuery.error, '评审条目加载失败')}
            retry={() => {
              void itemsQuery.refetch();
            }}
          />
        ) : (
          <ReviewItems
            items={rows}
            marks={marks}
            disabled={!editable}
            onOpen={(itemId, problem) => setSelected({ itemId, problem })}
          />
        )
      ) : (
        <Card title="整份产物评审">
          <p className="text-sm text-[var(--text-muted)]">
            需求与策略阶段按整份产物评审，请在产物卡片上标记问题。
          </p>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-5 py-3">
        <div className="min-w-0 text-sm">
          {submitMessage ? (
            <p role="status" className="text-[var(--text)]">
              {submitMessage}
            </p>
          ) : (
            <span className="text-[var(--text-muted)]">
              已标 {marks.length} 条问题
            </span>
          )}
          {submitError ? (
            <p role="alert" className="mt-1 text-sm text-[var(--danger)]">
              {submitError}
            </p>
          ) : null}
        </div>
        <Button
          onClick={() => {
            if (marks.length === 0) {
              setConfirmOpen(true);
            } else {
              void submit();
            }
          }}
          disabled={!editable || submitting}
        >
          {submitting
            ? '提交中'
            : marks.length === 0
              ? '确认通过并继续'
              : `提交评审（${marks.length}）`}
        </Button>
      </div>

      <ReviewMarkDrawer
        open={selectedRow !== null}
        onClose={() => setSelected(null)}
        projectId={projectId}
        runId={runId}
        reviewId={review.review_id}
        item={selectedRow}
        mark={selectedMark}
        initialProblem={selected?.problem}
        disabled={!editable}
      />

      <Drawer
        open={confirmOpen}
        onClose={() => {
          if (!submitting) {
            setConfirmOpen(false);
          }
        }}
        title="确认通过"
      >
        <div className="space-y-4">
          <p className="text-sm">
            本次没有标记问题，确认全部合格并通过？
          </p>
          <div className="flex items-center gap-2">
            <Button
              onClick={() => {
                void submit();
              }}
              disabled={submitting}
            >
              {submitting ? '提交中' : '确认通过'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => setConfirmOpen(false)}
              disabled={submitting}
            >
              取消
            </Button>
          </div>
        </div>
      </Drawer>
    </div>
  );
}
