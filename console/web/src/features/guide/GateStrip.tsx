import { GATE_DETAILS } from './guideData';

export interface GateStripProps {
  gates: string[];
}

export function GateStrip({ gates }: GateStripProps) {
  if (gates.length === 0) return null;

  const columns = `repeat(${gates.length}, minmax(0, 1fr))`;

  return (
    <div
      className="mt-4 grid gap-y-5 border-t border-[var(--border)] pt-4"
      style={{
        gridTemplateColumns: columns,
        maxWidth: gates.length <= 2 ? `${gates.length * 260}px` : undefined,
      }}
    >
      {gates.map((gate) => {
        const detail = GATE_DETAILS[gate];
        return (
          <div
            key={gate}
            className="min-w-0 border-l border-[var(--border)] pl-4 first:border-l-0 first:pl-0"
          >
            <div className="flex items-center gap-2">
              <span className="inline-flex rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[9px] font-medium text-[var(--accent-ink)]">
                {gate}
              </span>
              <span className="truncate text-[11.5px] font-medium">
                {detail?.name ?? gate}
              </span>
            </div>
            {detail ? (
              <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                {detail.description}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
