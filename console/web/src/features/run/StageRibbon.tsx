import type { CapabilitiesView, RunStatus } from '../../api/types';
import { PHASE_LABELS, parallelPhaseIds } from '../guide/guideData';
import { gateStatusLabel, phaseIds, statusLabel } from './status';

type Pipeline = CapabilitiesView['pipelines'][number];

const DONE_STATUSES = new Set([
  'passed',
  'pass',
  'succeeded',
  'success',
  'completed',
  'complete',
  'done',
]);

const DANGER_STATUSES = new Set(['fail', 'failed', 'failure', 'error', 'blocked']);

const GATE_TONE_CLASS: Record<string, string> = {
  success: 'bg-[var(--success-soft)] text-[var(--success)]',
  danger: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  warning: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  accent: 'bg-[var(--accent-soft)] text-[var(--accent-ink)]',
  neutral: 'bg-[var(--surface-muted)] text-[var(--text-faint)]',
};

function gateTone(status: string | undefined): string {
  const normalized = (status ?? '').toLowerCase();
  if (DONE_STATUSES.has(normalized)) return 'success';
  if (DANGER_STATUSES.has(normalized)) return 'danger';
  if (normalized === 'awaiting_review') return 'warning';
  if (['running', 'in_progress', 'active', 'started'].includes(normalized)) {
    return 'accent';
  }
  return 'neutral';
}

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
  const visiblePhases = phases.filter((phase) => !phase.id.includes('.'));
  const parallel = parallelPhaseIds(phases);

  if (visiblePhases.length === 0) {
    return null;
  }

  return (
    <div
      role="list"
      aria-label="阶段条"
      className="mb-4 flex overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)]"
    >
      {visiblePhases.map((phase) => {
        const raw = status.phases?.[phase.id]?.status ?? 'pending';
        const normalized = raw.toLowerCase();
        const current = status.current_phase === phase.id;
        const done = DONE_STATUSES.has(normalized);
        const danger = DANGER_STATUSES.has(normalized);
        const parallelPhase = parallel.has(phase.id);
        const phaseName = PHASE_LABELS[phase.name] ?? phase.name;
        return (
          <div
            role="listitem"
            key={phase.id}
            aria-label={`${phase.id} ${phaseName}，${statusLabel(raw)}${parallelPhase ? '，并行' : ''}`}
            className={[
              'shrink-0 grow basis-[132px] border-r border-[var(--border)] px-3.5 py-3 text-left last:border-r-0',
              current
                ? 'bg-[var(--accent-soft)] shadow-[inset_0_-2px_0_var(--accent)]'
                : danger
                  ? 'bg-[var(--danger-soft)] shadow-[inset_0_-2px_0_var(--danger)]'
                  : done
                    ? 'bg-[var(--surface-muted)]'
                    : '',
            ].join(' ')}
          >
            <span
              className={[
                'block text-xs font-medium leading-[1.3] whitespace-nowrap',
                current
                  ? 'text-[var(--accent-ink)]'
                  : done
                    ? 'text-[var(--text)]'
                    : 'text-[var(--text-muted)]',
              ].join(' ')}
            >
              {phase.id} {phaseName}
            </span>
            <span
              className={[
                'mt-[3px] block text-[10.5px]',
                current
                  ? 'text-[var(--accent-ink)]'
                  : danger
                    ? 'text-[var(--danger)]'
                    : 'text-[var(--text-faint)]',
              ].join(' ')}
            >
              {statusLabel(raw)}
            </span>
            {phase.gates.length > 0 ? (
              <span className="mt-[7px] flex flex-wrap gap-1">
                {phase.gates.map((gate) => (
                  <span
                    key={gate}
                    className={[
                      'inline-block rounded-full px-[7px] py-[2px] font-mono text-[10px]',
                      GATE_TONE_CLASS[gateTone(status.gates?.[gate])],
                    ].join(' ')}
                  >
                    {gate} {gateStatusLabel(status.gates?.[gate])}
                  </span>
                ))}
              </span>
            ) : null}
            {parallelPhase ? (
              <span className="mt-[7px] inline-block rounded-full border border-[var(--border-strong)] px-[7px] py-[1px] text-[9.5px] text-[var(--text-muted)]">
                并行
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
