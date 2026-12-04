interface TopbarProps {
  onOpenPalette: () => void;
}

export function Topbar({ onOpenPalette }: TopbarProps) {
  return (
    <header className="flex items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3 sm:px-6">
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold">验收测试设计控制台</p>
        <p className="truncate text-xs text-[var(--text-muted)]">
          只读视图 · 规则可编辑
        </p>
      </div>
      <button
        type="button"
        onClick={onOpenPalette}
        aria-label="打开命令面板"
        className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
      >
        搜索页面
        <kbd className="rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10px]">
          ⌘K
        </kbd>
      </button>
    </header>
  );
}
