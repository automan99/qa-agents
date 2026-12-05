import type { RunStatus } from '../../api/types';
import { CurrentPhaseCard } from './CurrentPhaseCard';
import { DecisionsPanel } from './DecisionsPanel';
import { GateStrip } from './GateStrip';
import { StageTimeline } from './StageTimeline';

export function RunStageView({ status }: { status: RunStatus }) {
  return (
    <div className="grid gap-4">
      <StageTimeline status={status} />
      <GateStrip status={status} />
      <div className="grid gap-4 lg:grid-cols-2">
        <CurrentPhaseCard status={status} />
        <DecisionsPanel status={status} />
      </div>
    </div>
  );
}
