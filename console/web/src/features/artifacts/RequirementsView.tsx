import { useQuery } from '@tanstack/react-query';
import { getRequirements } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import {
  apiErrorMessage,
  asStringArray,
  priorityTone,
  textOrDash,
} from './format';

export interface ArtifactViewProps {
  projectId: string;
  runId: string;
}

export function RequirementsView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['requirements', projectId, runId],
    queryFn: () => getRequirements(projectId, runId),
  });

  if (query.isPending) {
    return <Spinner label="加载需求" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '需求加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const items = query.data?.items ?? [];
  if (items.length === 0) {
    return (
      <EmptyState
        title="暂无需求"
        description="该运行尚未产出需求产物，或需求清单为空。"
      />
    );
  }

  return (
    <Paginated
      items={items}
      renderItems={(pageItems) => (
        <ul aria-label="需求列表" className="space-y-3">
          {pageItems.map((requirement) => {
        const covered = asStringArray(requirement.coveredTestPointIds);
        const uncovered = Boolean(requirement.uncovered);
        return (
          <li
            key={requirement.id}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-xs text-[var(--text-muted)]">
                    {textOrDash(requirement.id)}
                  </span>
                  <span className="text-sm font-semibold">
                    {textOrDash(requirement.title)}
                  </span>
                </p>
                {requirement.description ? (
                  <p className="mt-1 text-sm text-[var(--text-muted)]">
                    {requirement.description}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-[var(--text-muted)]">优先级</span>
                <Badge tone={priorityTone(requirement.priority)}>
                  {textOrDash(requirement.priority)}
                </Badge>
                <Badge tone={uncovered ? 'danger' : 'success'}>
                  {uncovered ? '未覆盖' : '已覆盖'}
                </Badge>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[var(--text-muted)]">覆盖测试点：</span>
              {covered.length > 0 ? (
                covered.map((id) => (
                  <Badge key={id} tone="accent">
                    {id}
                  </Badge>
                ))
              ) : (
                <span className="text-[var(--text-muted)]">—</span>
              )}
            </div>

            <div className="mt-2 flex flex-wrap gap-3 text-xs text-[var(--text-muted)]">
              <span>类型：{textOrDash(requirement.type)}</span>
              <span>可信度：{textOrDash(requirement.trustLevel)}</span>
              <span>
                置信度：
                {typeof requirement.confidence === 'number'
                  ? requirement.confidence.toFixed(2)
                  : '—'}
              </span>
              <span>状态：{textOrDash(requirement.status)}</span>
            </div>
          </li>
        );
          })}
        </ul>
      )}
    />
  );
}
