import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import {
  getReview,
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
  TreeNode,
} from '../../api/types';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Drawer } from '../../ui/Drawer';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage } from '../artifacts/format';
import { TreeView } from '../artifacts/TreeView';
import { collectLeafIds } from '../artifacts/useTree';
import { WorkspaceHitlDrawer } from '../settings/WorkspaceHitlDrawer';
import { ReviewArtifactPanel } from './ReviewArtifactPanel';
import { ReviewItems } from './ReviewItems';
import type { ReviewItemRow } from './ReviewItems';
import { ReviewMarkDrawer } from './ReviewMarkDrawer';
import { formatTime } from './status';

const STAGE_LABEL: Record<HitlStage, string> = {
  requirement: '需求',
  strategy: '策略',
  test_points: '测试点',
  cases: '用例',
};

const STAGE_ORDER: HitlStage[] = [
  'requirement',
  'strategy',
  'test_points',
  'cases',
];

function firstActiveStage(reviews: ReviewView[]): HitlStage | null {
  return (
    STAGE_ORDER.find((stage) =>
      reviews.some((review) => review.stage === stage),
    ) ?? null
  );
}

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

function StageTabs({
  stage,
  counts,
  onSelect,
}: {
  stage: HitlStage;
  counts: Map<HitlStage, number>;
  onSelect: (stage: HitlStage) => void;
}) {
  const options = STAGE_ORDER.filter(
    (option) =>
      counts.has(option) || option === 'test_points' || option === 'cases',
  );
  return (
    <div
      role="group"
      aria-label="评审对象"
      className="inline-flex flex-wrap gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-2)] p-1"
    >
      {options.map((option) => {
        const active = option === stage;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(option)}
            className={[
              'rounded-full px-3 py-1 text-xs transition-colors',
              active
                ? 'bg-[var(--surface)] font-medium text-[var(--text)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text)]',
            ].join(' ')}
          >
            {STAGE_LABEL[option]} {counts.get(option) ?? 0}
          </button>
        );
      })}
    </div>
  );
}

export function RunReviewView({ projectId, runId }: RunReviewViewProps) {
  const queryClient = useQueryClient();
  const reviewsQuery = useQuery({
    queryKey: ['reviews', projectId, runId],
    queryFn: () => getReviews(projectId, runId, { allRounds: true }),
  });

  const reviews = reviewsQuery.data?.items ?? [];
  const hasActiveFlags = reviews.some((item) => item.active);
  const activeReviews = hasActiveFlags
    ? reviews.filter((item) => item.active)
    : reviews;
  const [chosenStage, setChosenStage] = useState<HitlStage | null>(null);
  const pendingStage = firstActiveStage(activeReviews.filter(isActive));
  const stage =
    chosenStage ?? pendingStage ?? firstActiveStage(activeReviews) ?? 'cases';
  const stageReviews = activeReviews.filter((item) => item.stage === stage);
  const candidate = stageReviews.find(isActive) ?? stageReviews[0] ?? null;
  const historyReviews = hasActiveFlags
    ? reviews
        .filter((item) => !item.active)
        .sort(
          (left, right) =>
            right.round - left.round ||
            right.created_at.localeCompare(left.created_at) ||
            right.review_id.localeCompare(left.review_id),
        )
    : [];

  // List responses do not compute staleness; read the active round by id so
  // the stale banner reflects artifacts that changed during the review.
  const detailQuery = useQuery({
    queryKey: [
      'reviews',
      projectId,
      runId,
      'detail',
      candidate?.review_id ?? 'none',
    ],
    enabled: Boolean(candidate),
    queryFn: () => getReview(projectId, runId, candidate?.review_id ?? ''),
  });

  const review = detailQuery.data ?? candidate;
  const isItemStage = stage === 'test_points' || stage === 'cases';
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [visibleIds, setVisibleIds] = useState<Set<string> | null>(null);

  function chooseStage(next: HitlStage): void {
    setChosenStage(next);
    setSelectedNodeId(null);
    setVisibleIds(null);
  }

  function selectTreeNode(node: TreeNode | null): void {
    setSelectedNodeId(node?.id ?? null);
    setVisibleIds(node ? new Set(collectLeafIds(node)) : null);
  }

  const itemsQuery = useQuery({
    queryKey: ['review-items', projectId, runId, stage],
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
  const [hitlOpen, setHitlOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const stageCounts = new Map<HitlStage, number>();
  for (const item of reviews) {
    stageCounts.set(item.stage, (stageCounts.get(item.stage) ?? 0) + 1);
  }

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
      <div className="space-y-4">
        <StageTabs
          stage={stage}
          counts={stageCounts}
          onSelect={chooseStage}
        />
        <EmptyState
          title="该阶段暂无评审"
          description="该阶段还没有打开的人工评审；门禁通过并启用 HITL 后会自动出现。"
        />
      </div>
    );
  }

  const stale = Boolean(review.stale);
  const editable = review.status === 'open' && !stale;
  const marks = review.marks ?? [];
  const artifactRows: ReviewItemRow[] = review.targets.map((target) => ({
    id: target.artifact,
    title: target.artifact,
    module: '',
    kind: 'artifact',
    raw: null,
  }));
  const rows = isItemStage ? itemsQuery.data?.items ?? [] : artifactRows;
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
      <StageTabs stage={stage} counts={stageCounts} onSelect={chooseStage} />
      <Card
        title={`评审 · ${STAGE_LABEL[review.stage]}（${review.phase}）`}
        actions={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setHitlOpen(true)}
            >
              空间默认
            </Button>
            <Badge tone={statusTone(review.status)}>
              {STATUS_LABEL[review.status]}
            </Badge>
          </div>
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
          <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
            <div className="min-w-0">
              <TreeView
                projectId={projectId}
                runId={runId}
                type={
                  stage === 'test_points' ? 'test_points' : 'test_cases'
                }
                selectedId={selectedNodeId ?? undefined}
                onSelect={selectTreeNode}
              />
            </div>
            <div className="min-w-0">
              <ReviewItems
                items={rows}
                marks={marks}
                disabled={!editable}
                visibleIds={visibleIds ?? undefined}
                onOpen={(itemId, problem) =>
                  setSelected({ itemId, problem })
                }
              />
            </div>
          </div>
        )
      ) : (
        <ReviewArtifactPanel
          projectId={projectId}
          runId={runId}
          review={review}
          marks={marks}
          disabled={!editable}
          onOpen={(itemId, problem) => setSelected({ itemId, problem })}
        />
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

      {historyReviews.length > 0 ? (
        <Card title={`历史轮次（${historyReviews.length}）`}>
          <Paginated
            items={historyReviews}
            resetKey={review.review_id}
            renderItems={(pageItems) => (
              <ul className="space-y-2">
                {pageItems.map((item) => (
                  <li key={item.review_id}>
                    <details className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-2">
                      <summary className="cursor-pointer text-sm">
                        第 {item.round} 轮 · {STATUS_LABEL[item.status]} ·{' '}
                        {item.marks.length} 条问题
                        {item.submitted_at
                          ? ` · ${formatTime(item.submitted_at)}`
                          : ''}
                      </summary>
                      {item.marks.length === 0 ? (
                        <p className="mt-2 text-xs text-[var(--text-muted)]">
                          本轮没有标记问题。
                        </p>
                      ) : (
                        <ul
                          aria-label={`第 ${item.round} 轮问题`}
                          className="mt-2 space-y-1 text-sm"
                        >
                          {item.marks.map((historyMark) => (
                            <li key={historyMark.item_id}>
                              <span className="font-mono text-xs">
                                {historyMark.item_id}
                              </span>
                              ：{historyMark.note}
                            </li>
                          ))}
                        </ul>
                      )}
                    </details>
                  </li>
                ))}
              </ul>
            )}
          />
        </Card>
      ) : null}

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

      <WorkspaceHitlDrawer
        open={hitlOpen}
        onClose={() => setHitlOpen(false)}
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
