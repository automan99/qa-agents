export interface ErrorStateProps {
  message: string;
  retry?: () => void;
}

export function ErrorState({ message, retry }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-[18px] border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-5 py-4"
    >
      <h3 className="text-[13.5px] font-semibold text-[var(--danger)]">
        出错了
      </h3>
      <p className="text-[13px] leading-relaxed text-[var(--text)]">{message}</p>
      {retry ? (
        <button
          type="button"
          onClick={retry}
          className="mt-1 inline-flex h-8 items-center rounded-full border border-[var(--danger)] px-3 text-[12px] font-medium text-[var(--danger)] transition-colors hover:bg-[var(--surface)]"
        >
          重试
        </button>
      ) : null}
    </div>
  );
}
