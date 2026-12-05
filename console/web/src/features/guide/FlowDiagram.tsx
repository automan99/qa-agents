import { Badge } from '../../ui/Badge';
import type { CapabilitiesView } from '../../api/types';

export type Pipeline = CapabilitiesView['pipelines'][number];
export type PipelinePhase = Pipeline['phases'][number];

export interface FlowDiagramProps {
  phases: PipelinePhase[];
}

export function FlowDiagram({ phases }: FlowDiagramProps) {
  if (phases.length === 0) {
    return <p className="text-sm text-[var(--text-muted)]">阶段流程尚未配置</p>;
  }

  return (
    <ol
      aria-label="阶段流程"
      className="flex snap-x gap-2 overflow-x-auto pb-2"
    >
      {phases.map((phase) => (
        <li
          key={phase.id}
          className="flex min-w-[172px] shrink-0 snap-start flex-col gap-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] p-3"
        >
          <div className="flex items-baseline gap-2">
            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent)]">
              {phase.id}
            </span>
            <span className="min-w-0 truncate text-xs text-[var(--text-muted)]">
              {phase.name || '—'}
            </span>
          </div>
          <p className="truncate text-xs text-[var(--text-muted)]">
            代理：<span className="text-[var(--text)]">{phase.agent || '—'}</span>
          </p>
          {phase.gates.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-xs text-[var(--text-muted)]">门禁</span>
              {phase.gates.map((gate) => (
                <Badge key={gate} tone="warning">
                  {gate}
                </Badge>
              ))}
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
