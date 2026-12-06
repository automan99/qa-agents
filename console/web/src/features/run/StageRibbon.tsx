import type { CapabilitiesView, RunStatus } from '../../api/types';
import { PHASE_LABELS } from '../guide/guideData';
import { gateStatusLabel, phaseIds, statusLabel, statusTone } from './status';

type Pipeline = CapabilitiesView['pipelines'][number];
type Tone = ReturnType<typeof statusTone>;

const TONE_CHIP: Record<Tone, string> = {
  success: 'border-[var(--success)] bg-[var(--success-soft)]',
  accent: 'border-[var(--accent)] bg-[var(--accent-soft)]',
  warning: 'border-[var(--warning)] bg-[var(--warning-soft)]',
  danger: 'border-[var(--danger)] bg-[var(--danger-soft)]',
  neutral: 'border-[var(--border)] bg-[var(--surface)]',
};

export interface StageRibbonProps {
  status: RunStatus;
  pipeline: Pipeline | null;
}

export function StageRibbon({ status, pipeline }: StageRibbonProps) {
  const phases =
    pipeline?.phases ??
    phaseIds(status).map((id) => ({
      id,
      name: id,
      agent: '',
      dependsOn: [],
      gates: [],
    }));

  if (phases.length === 0) {
    return null;
  }

  return (
    <div
      role="list"
      aria-label="阶段条"
      className="mb-4 flex gap-2 overflow-x-auto pb-1"
    >
      {phases.map((phase) => {
        const raw = status.phases?.[phase.id]?.status ?? 'pending';
        const tone = statusTone(raw);
        const current = status.current_phase === phase.id;
        return (
          <div
            role="listitem"
            key={phase.id}
            aria-label={`${phase.id} ${statusLabel(raw)}`}
            className={[
              'min-w-[132px] shrink-0 rounded-[var(--radius)] border px-3 py-2',
              TONE_CHIP[tone],
              current ? 'ring-1 ring-[var(--accent)]' : '',
            ].join(' ')}
          >
            <span className="text-xs font-medium">
              {phase.id} {PHASE_LABELS[phase.name] ?? phase.name}
            </span>
            <span className="mt-0.5 block text-[11px] text-[var(--text-muted)]">
              {statusLabel(raw)}
            </span>
            {phase.gates.length > 0 ? (
              <span className="mt-1 flex flex-wrap gap-1">
                {phase.gates.map((gate) => (
                  <span
                    key={gate}
                    className="rounded-full bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
                  >
                    {gate} {gateStatusLabel(status.gates?.[gate])}
                  </span>
                ))}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
