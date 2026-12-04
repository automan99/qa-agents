import type { RunStatus } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';

export function PendingDecisions({ status }: { status: RunStatus }) {
  const decisions = status.pending_decisions ?? [];
  return (
    <Card
      title="待决策事项"
      actions={
        <Badge tone={decisions.length > 0 ? 'warning' : 'neutral'}>
          {decisions.length} 项
        </Badge>
      }
    >
      {decisions.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">暂无待决策事项</p>
      ) : (
        <ul role="list" aria-label="待决策事项" className="space-y-2">
          {decisions.map((decision, index) => {
            const source = decision.source || '未知来源';
            const message = decision.message || '（无说明）';
            return (
              <li
                key={decision.id ?? `${source}-${index}`}
                aria-label={`${source} ${message}`}
                className="rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-2"
              >
                <Badge tone="warning">{source}</Badge>
                <p className="mt-1 break-words text-sm">{message}</p>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
