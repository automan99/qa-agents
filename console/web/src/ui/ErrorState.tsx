export interface ErrorStateProps {
  message: string;
  retry?: () => void;
}

export function ErrorState({ message, retry }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--danger-soft)] px-4 py-3"
    >
      <h3 className="text-sm font-semibold text-[var(--danger)]">出错了</h3>
      <p className="text-sm text-[var(--text)]">{message}</p>
      {retry ? (
        <button
          type="button"
          onClick={retry}
          className="rounded-[var(--radius)] border border-[var(--danger)] px-3 py-1 text-xs font-medium text-[var(--danger)] hover:bg-[var(--surface)]"
        >
          重试
        </button>
      ) : null}
    </div>
  );
}
