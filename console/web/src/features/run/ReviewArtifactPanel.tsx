import { useQuery } from '@tanstack/react-query';
import { getArtifact } from '../../api/endpoints';
import type { ReviewMark, ReviewTarget, ReviewView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage } from '../artifacts/format';
import { RequirementsView } from '../artifacts/RequirementsView';
import { StrategyView } from '../artifacts/StrategyView';

interface ChangeEntry {
  change_id: string;
  change_type: string | null;
  target: string;
  description: string | null;
  requires_confirmation: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function changeDescription(change: Record<string, unknown>): string | null {
  const after = isRecord(change.after) ? change.after : {};
  const before = isRecord(change.before) ? change.before : {};
  return (
    text(change.description) ??
    text(after.description) ??
    text(after.summary) ??
    text(after.title) ??
    text(before.description) ??
    text(before.title)
  );
}

/** Extract the compact change summary from a `change-ir.json` payload. */
function changeEntries(data: unknown): ChangeEntry[] {
  if (!isRecord(data) || !Array.isArray(data.changes)) {
    return [];
  }
  return data.changes.filter(isRecord).map((change) => {
    const entityType = text(change.entity_type) ?? '';
    const entityId = text(change.entity_id) ?? text(change.target) ?? '';
    return {
      change_id: text(change.change_id) ?? '—',
      change_type: text(change.change_type),
      target:
        entityType && entityId
          ? `${entityType}:${entityId}`
          : entityId || entityType || '—',
      description: changeDescription(change),
      requires_confirmation: change.requires_confirmation === true,
    };
  });
}

function ChangeSummary({ data }: { data: unknown }) {
  const entries = changeEntries(data);
  if (entries.length === 0) {
    return (
      <pre
        aria-label="变更原始 JSON"
        className="max-h-72 overflow-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs leading-relaxed"
      >
        {JSON.stringify(data, null, 2) ?? 'null'}
      </pre>
    );
  }
  return (
    <Paginated
      items={entries}
      renderItems={(pageItems) => (
        <ul aria-label="变更摘要" className="space-y-2">
          {pageItems.map((entry, index) => (
            <li
              key={`${entry.change_id}-${index}`}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] p-3"
            >
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">{entry.change_id}</span>
                <Badge tone="accent">{entry.change_type ?? '变更'}</Badge>
                <Badge
                  tone={entry.requires_confirmation ? 'warning' : 'neutral'}
                >
                  {entry.requires_confirmation ? '需要确认' : '无需确认'}
                </Badge>
              </p>
              <p className="mt-1 text-sm">目标：{entry.target}</p>
              <p className="mt-1 text-sm text-[var(--text-muted)]">
                说明：{entry.description ?? '—'}
              </p>
            </li>
          ))}
        </ul>
      )}
    />
  );
}

function shortHash(hash: string): string {
  return hash.length > 19 ? `${hash.slice(0, 19)}…` : hash;
}

function ArtifactCard({
  projectId,
  runId,
  target,
  marked,
  disabled,
  showChange,
  onOpen,
}: {
  projectId: string;
  runId: string;
  target: ReviewTarget;
  marked: boolean;
  disabled: boolean;
  showChange: boolean;
  onOpen: (itemId: string, problem?: boolean) => void;
}) {
  const artifactQuery = useQuery({
    queryKey: ['review-artifact', projectId, runId, target.artifact],
    enabled: showChange,
    queryFn: () => getArtifact<unknown>(projectId, runId, target.artifact),
  });

  return (
    <article className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-all font-mono text-sm">{target.artifact}</p>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            条目：{target.item_count} · 哈希：
            {shortHash(target.content_hash)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={marked ? 'danger' : 'neutral'}>
            {marked ? '有问题' : '合格'}
          </Badge>
          <Button
            size="sm"
            variant={marked ? 'secondary' : 'ghost'}
            aria-label={`${target.artifact} 有问题`}
            aria-pressed={marked}
            disabled={disabled}
            onClick={() => onOpen(target.artifact, !marked)}
          >
            有问题
          </Button>
        </div>
      </header>

      {showChange ? (
        <div className="mt-3">
          {artifactQuery.isPending ? (
            <Spinner label="加载变更摘要" />
          ) : artifactQuery.isError ? (
            <ErrorState
              message={apiErrorMessage(artifactQuery.error, '变更摘要加载失败')}
              retry={() => {
                void artifactQuery.refetch();
              }}
            />
          ) : (
            <ChangeSummary data={artifactQuery.data?.data} />
          )}
        </div>
      ) : null}
    </article>
  );
}

export interface ReviewArtifactPanelProps {
  projectId: string;
  runId: string;
  review: ReviewView;
  marks: ReviewMark[];
  disabled?: boolean;
  onOpen: (itemId: string, problem?: boolean) => void;
}

/**
 * Whole-artifact review for the requirement and strategy stages. Requirement
 * and strategy content reuse the read-only artifact views; each target file
 * gets its own problem mark. Change C2 shows the change IR summary with a raw
 * JSON fallback.
 */
export function ReviewArtifactPanel({
  projectId,
  runId,
  review,
  marks,
  disabled = false,
  onOpen,
}: ReviewArtifactPanelProps) {
  const markedIds = new Set(marks.map((item) => item.item_id));
  const changeStage =
    review.dag.toLowerCase().includes('change') ||
    review.targets.some((target) => target.artifact === 'change-ir.json');

  return (
    <div className="space-y-4">
      {!changeStage && review.stage === 'requirement' ? (
        <Card title="需求内容（只读）">
          <RequirementsView projectId={projectId} runId={runId} />
        </Card>
      ) : null}
      {!changeStage && review.stage === 'strategy' ? (
        <Card title="策略内容（只读）">
          <StrategyView projectId={projectId} runId={runId} />
        </Card>
      ) : null}

      <Card title="评审产物">
        {review.targets.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有评审目标。</p>
        ) : (
          <Paginated
            items={review.targets}
            resetKey={review.review_id}
            renderItems={(pageItems) => (
              <div className="space-y-3">
                {pageItems.map((target) => (
                  <ArtifactCard
                    key={target.artifact}
                    projectId={projectId}
                    runId={runId}
                    target={target}
                    marked={markedIds.has(target.artifact)}
                    disabled={disabled}
                    showChange={
                      changeStage && target.artifact === 'change-ir.json'
                    }
                    onOpen={onOpen}
                  />
                ))}
              </div>
            )}
          />
        )}
      </Card>
    </div>
  );
}
