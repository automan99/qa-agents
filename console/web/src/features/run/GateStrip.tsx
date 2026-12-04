import type { RunStatus } from '../../api/types';
import { Card } from '../../ui/Card';
import { gateIds, gateStatusLabel, statusTone } from './status';

const GATE_CLASS = {
  neutral:
    'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]',
  success:
    'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]',
  warning:
    'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]',
  danger:
    'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]',
  accent:
    'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]',
} as const;

export function GateStrip({ status }: { status: RunStatus }) {
  const gates = status.gates ?? {};
  const ids = gateIds(status);
  return (
    <Card title="门禁">
      {ids.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">暂无门禁信息</p>
      ) : (
        <ul
          role="list"
          aria-label="门禁状态"
          className="flex flex-wrap gap-2"
        >
          {ids.map((id) => {
            const rawStatus = gates[id];
            const label = gateStatusLabel(rawStatus);
            const tone = rawStatus ? statusTone(rawStatus) : 'neutral';
            return (
              <li
                key={id}
                aria-label={`${id} ${label}`}
                className={`rounded-full border px-3 py-1 text-sm font-medium ${GATE_CLASS[tone]}`}
              >
                {`${id} ${label}`}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
