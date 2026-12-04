import type { RunStatus } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import type { BadgeTone } from '../../ui/Badge';
import { formatTime, phaseIds, statusLabel, statusTone } from './status';

const DOT: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--neutral)]',
  success: 'bg-[var(--success)]',
  warning: 'bg-[var(--warning)]',
  danger: 'bg-[var(--danger)]',
  accent: 'bg-[var(--accent)]',
};

export function StageTimeline({ status }: { status: RunStatus }) {
  const phases = status.phases ?? {};
  return (
    <Card title="阶段时间线">
      <ol
        role="list"
        aria-label="阶段时间线"
        className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3"
      >
        {phaseIds(status).map((id) => {
          const phase = phases[id];
          const rawStatus = phase?.status ?? 'pending';
          const label = statusLabel(rawStatus);
          const tone = statusTone(rawStatus);
          return (
            <li
              key={id}
              aria-label={`${id} ${label}`}
              className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
            >
              <span
                aria-hidden="true"
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[tone]}`}
              />
              <span className="font-medium">{id}</span>
              <Badge tone={tone}>{label}</Badge>
              {phase?.started_at ? (
                <span className="text-xs text-[var(--text-muted)]">
                  开始 {formatTime(phase.started_at)}
                </span>
              ) : null}
              {phase?.finished_at ? (
                <span className="text-xs text-[var(--text-muted)]">
                  完成 {formatTime(phase.finished_at)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
