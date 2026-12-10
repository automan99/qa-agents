import { useQuery } from '@tanstack/react-query';
import { getEffectiveRules } from '../../api/endpoints';
import type { RuleView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { DataTable } from '../../ui/DataTable';
import type { DataTableColumn } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { scopeLabel, typeLabel } from './ruleLabels';

const columns: DataTableColumn<RuleView>[] = [
  { key: 'id', header: 'ID' },
  { key: 'name', header: '名称' },
  {
    key: 'scope',
    header: '范围',
    render: (rule) => <Badge tone="accent">{scopeLabel(rule.scope)}</Badge>,
  },
  { key: 'type', header: '类型', render: (rule) => typeLabel(rule.type) },
  { key: 'priority', header: '优先级' },
  {
    key: 'enabled',
    header: '状态',
    render: (rule) =>
      rule.enabled ? (
        <Badge tone="success">启用</Badge>
      ) : (
        <Badge tone="neutral">停用</Badge>
      ),
  },
];

export function EffectiveRulesView() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['rules', 'effective'],
    queryFn: getEffectiveRules,
  });

  if (isPending) {
    return <Spinner label="计算生效规则中" />;
  }

  if (error) {
    return (
      <ErrorState
        message={error instanceof Error ? error.message : '加载生效规则失败'}
        retry={() => {
          void refetch();
        }}
      />
    );
  }

  const selected = data?.selected ?? [];
  const conflicts = data?.conflicts ?? [];

  return (
    <div className="flex flex-col gap-4">
      <Card
        title={`当前生效规则（${selected.length}）`}
        actions={
          conflicts.length > 0 ? (
            <Badge tone="warning">{conflicts.length} 项冲突</Badge>
          ) : (
            <Badge tone="success">无冲突</Badge>
          )
        }
      >
        {selected.length === 0 ? (
          <EmptyState title="没有生效规则" />
        ) : (
          <DataTable<RuleView>
            columns={columns}
            rows={selected}
            getKey={(rule) => rule.id}
          />
        )}
      </Card>
      {conflicts.length > 0 ? (
        <Card title="选择过程中的冲突">
          <Paginated
            items={conflicts}
            renderItems={(pageItems) => (
              <ul
                aria-label="生效规则冲突"
                className="flex flex-col gap-1 text-sm"
              >
                {pageItems.map((conflict, index) => (
                  <li
                    key={`${index}-${conflict}`}
                    className="text-[var(--danger)]"
                  >
                    {conflict}
                  </li>
                ))}
              </ul>
            )}
          />
        </Card>
      ) : null}
    </div>
  );
}
