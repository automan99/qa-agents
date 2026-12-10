import { useQuery } from '@tanstack/react-query';
import { getRuleConflicts } from '../../api/endpoints';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';

export function ConflictsView() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['rules', 'conflicts'],
    queryFn: getRuleConflicts,
  });

  if (isPending) {
    return <Spinner label="检查规则冲突中" />;
  }

  if (error) {
    return (
      <ErrorState
        message={error instanceof Error ? error.message : '加载规则冲突失败'}
        retry={() => {
          void refetch();
        }}
      />
    );
  }

  const conflicts = data?.conflicts ?? [];

  if (conflicts.length === 0) {
    return (
      <EmptyState
        title="没有冲突或告警"
        description="当前规则选择没有发现冲突。"
      />
    );
  }

  return (
    <Card title={`冲突与告警（${conflicts.length}）`}>
      <Paginated
        items={conflicts}
        renderItems={(pageItems) => (
          <ul
            aria-label="规则冲突列表"
            className="flex flex-col gap-2 text-sm"
          >
            {pageItems.map((conflict, index) => (
              <li
                key={`${index}-${conflict}`}
                className="rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-2 text-[var(--text)]"
              >
                {conflict}
              </li>
            ))}
          </ul>
        )}
      />
    </Card>
  );
}
