import {
  PHASE_LABELS,
  PIPELINE_META,
  parallelPhaseIds,
  uniqueGates,
} from './guideData';
import type { Pipeline } from './guideData';
import { GateStrip } from './GateStrip';
import { PhaseDetails } from './PhaseDetails';

export interface PipelineTrackProps {
  pipeline: Pipeline;
}

export function PipelineTrack({ pipeline }: PipelineTrackProps) {
  const { phases } = pipeline;
  const parallel = parallelPhaseIds(phases);
  const gates = uniqueGates(phases);
  const step = phases.length > 1 ? 80 / (phases.length - 1) : 0;

  return (
    <section className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-5 pb-5 pt-5 sm:px-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[21px] font-semibold tracking-[-0.03em]">
            {PIPELINE_META[pipeline.id]?.title ?? pipeline.id}
          </h2>
          <p className="mt-1 font-mono text-[10.5px] text-[var(--text-faint)]">
            {pipeline.id}
          </p>
          {pipeline.description ? (
            <p className="mt-2 max-w-xl text-[12.5px] leading-relaxed text-[var(--text-muted)]">
              {pipeline.description}
            </p>
          ) : null}
        </div>
        <p className="shrink-0 text-right text-[12px] text-[var(--text-muted)]">
          {phases.length} 阶段 · {gates.length} 门禁
        </p>
      </div>

      <div className="mt-5 overflow-x-auto pb-1">
        <div className="pipeline-track-wrap">
          <div className="pipeline-track-line" aria-hidden="true" />
          <ol aria-label="阶段流程" className="pipeline-track">
            {phases.map((phase, index) => {
              const side = index % 2 === 0 ? 'up' : 'down';
              const gate = phase.gates[0];
              const isGate = Boolean(gate);
              const isParallel = parallel.has(phase.id);
              const left =
                phases.length > 1 ? `${10 + index * step}%` : '50%';
              return (
                <li
                  key={phase.id}
                  className={[
                    'pipeline-node',
                    side,
                    isGate ? 'gate' : '',
                  ].join(' ')}
                  style={{ left }}
                >
                  <span className="pipeline-dot" aria-hidden="true" />
                  <div className="pipeline-label">
                    <div className="pipeline-head">
                      <span className="pipeline-pid">{phase.id}</span>
                      {gate ? (
                        <span className="pipeline-gate">{gate}</span>
                      ) : isParallel ? (
                        <span className="pipeline-par">并行</span>
                      ) : null}
                    </div>
                    <div className="pipeline-name">
                      {PHASE_LABELS[phase.name] ?? phase.name}
                    </div>
                    <div className="pipeline-agent">{phase.agent}</div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <PhaseDetails phases={phases} />

      <GateStrip gates={gates} />
    </section>
  );
}
