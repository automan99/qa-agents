import {
  PHASE_JOBS,
  PHASE_LABELS,
} from './guideData';
import type { PipelinePhase } from './guideData';

export interface PhaseDetailsProps {
  phases: PipelinePhase[];
}

export function PhaseDetails({ phases }: PhaseDetailsProps) {
  return (
    <div className="mt-5 overflow-x-auto border-t border-[var(--border)] pt-1">
      <table className="w-full min-w-[640px] text-left text-[12px]">
        <thead className="text-[10.5px] text-[var(--text-faint)]">
          <tr>
            <th className="w-[150px] py-2 pr-3 font-medium">阶段</th>
            <th className="py-2 pr-3 font-medium">做什么</th>
            <th className="w-[180px] py-2 pr-3 font-medium">代理</th>
            <th className="w-[72px] py-2 text-right font-medium">门禁</th>
          </tr>
        </thead>
        <tbody>
          {phases.map((phase) => (
            <tr
              key={phase.id}
              className="border-t border-[var(--border)] align-top"
            >
              <td className="py-2.5 pr-3 whitespace-nowrap">
                <span className="font-mono text-[10px] text-[var(--text-faint)]">
                  {phase.id}
                </span>
                <span className="ml-2 text-[12px] font-medium">
                  {PHASE_LABELS[phase.name] ?? phase.name}
                </span>
              </td>
              <td className="py-2.5 pr-3 text-[var(--text-muted)]">
                {PHASE_JOBS[phase.name] ?? '—'}
              </td>
              <td className="py-2.5 pr-3 font-mono text-[9.5px] text-[var(--text-muted)]">
                {phase.agent}
              </td>
              <td className="py-2.5 text-right">
                {phase.gates.length > 0 ? (
                  <span className="inline-flex flex-wrap justify-end gap-1">
                    {phase.gates.map((gate) => (
                      <span
                        key={gate}
                        className="inline-flex rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[9px] font-medium text-[var(--accent-ink)]"
                      >
                        {gate}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="text-[var(--text-faint)]">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
