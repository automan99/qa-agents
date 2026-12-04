export interface SpinnerProps {
  label?: string;
}

export function Spinner({ label = '加载中' }: SpinnerProps) {
  return (
    <div
      role="status"
      aria-label={label}
      className="inline-flex items-center gap-2 text-sm text-[var(--text-muted)]"
    >
      <span
        aria-hidden="true"
        className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--border)] border-t-[var(--accent)]"
      />
      <span>{label}</span>
    </div>
  );
}
