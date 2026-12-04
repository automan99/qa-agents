import { useEffect } from 'react';
import type { ReactNode } from 'react';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
}

export function Drawer({ open, onClose, title, children }: DrawerProps) {
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button
        type="button"
        aria-label="关闭抽屉"
        onClick={onClose}
        className="absolute inset-0 bg-black/30"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : '抽屉'}
        className="relative flex h-full w-[min(480px,100vw)] flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3">
          <div className="min-w-0 text-base font-semibold">{title}</div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="rounded-[var(--radius)] px-2 py-1 text-lg leading-none text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
          >
            ×
          </button>
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}
