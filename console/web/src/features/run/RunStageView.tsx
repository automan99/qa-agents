import { Link } from 'react-router-dom';
import type { RunStatus } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { CurrentPhaseCard } from './CurrentPhaseCard';
import { DecisionsPanel } from './DecisionsPanel';
import { GateStrip } from './GateStrip';
import { StageTimeline } from './StageTimeline';

function ReviewPendingCard({ status }: { status: RunStatus }) {
  const pending = status.pending_reviews ?? [];
  if (pending.length === 0) {
    return null;
  }
  const href = `/runs/${encodeURIComponent(
    status.project_id,
  )}/${encodeURIComponent(status.run_id)}/review`;
  return (
    <Card
      title="待评审"
      actions={<Badge tone="warning">{pending.length} 项</Badge>}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-[var(--text-muted)]">
          有 {pending.length} 个阶段等待人工评审：
          {pending.map((item) => item.phase ?? item.stage).join('、')}
        </p>
        <Link
          to={href}
          className="inline-flex h-8 items-center rounded-full bg-[var(--accent)] px-3 text-[12px] font-medium text-white"
        >
          去评审
        </Link>
      </div>
    </Card>
  );
}

export function RunStageView({ status }: { status: RunStatus }) {
  return (
    <div className="grid gap-4">
      <StageTimeline status={status} />
      <ReviewPendingCard status={status} />
      <GateStrip status={status} />
      <div className="grid gap-4 lg:grid-cols-2">
        <CurrentPhaseCard status={status} />
        <DecisionsPanel status={status} />
      </div>
    </div>
  );
}
