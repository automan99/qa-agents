import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

export interface PaletteRoute {
  id: string;
  label: string;
  path: string;
}

export const PALETTE_ROUTES: PaletteRoute[] = [
  { id: 'workbench', label: '工作台', path: '/workbench' },
  { id: 'runs', label: '运行', path: '/runs' },
  { id: 'product', label: '产品', path: '/product' },
  { id: 'agents', label: 'Agent', path: '/agents' },
  { id: 'skills', label: '技能', path: '/skills' },
  { id: 'rules', label: '规则', path: '/rules' },
  { id: 'guide', label: '指引', path: '/guide' },
  { id: 'settings', label: '设置', path: '/settings' },
];

interface CommandPaletteProps {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}

export function CommandPalette({ open, onOpen, onClose }: CommandPaletteProps) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        if (open) {
          onClose();
        } else {
          onOpen();
        }
        return;
      }
      if (event.key === 'Escape' && open) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onOpen, onClose]);

  useEffect(() => {
    if (open) {
      setQuery('');
      inputRef.current?.focus();
    }
  }, [open]);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return PALETTE_ROUTES;
    }
    return PALETTE_ROUTES.filter((route) =>
      route.label.toLowerCase().includes(needle),
    );
  }, [query]);

  if (!open) {
    return null;
  }

  function go(path: string) {
    onClose();
    navigate(path);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-24">
      <button
        type="button"
        aria-label="关闭命令面板"
        onClick={onClose}
        className="absolute inset-0 bg-black/30"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="relative w-[min(560px,92vw)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] shadow-xl"
      >
        <input
          ref={inputRef}
          aria-label="搜索页面"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && results[0]) {
              event.preventDefault();
              go(results[0].path);
            }
          }}
          placeholder="搜索页面…"
          className="w-full border-b border-[var(--border)] bg-transparent px-4 py-3 text-sm outline-none"
        />
        <ul className="max-h-80 overflow-y-auto p-2">
          {results.map((route) => (
            <li key={route.id}>
              <button
                type="button"
                onClick={() => go(route.path)}
                className="flex w-full items-center justify-between rounded-[var(--radius)] px-3 py-2 text-left text-sm hover:bg-[var(--surface-muted)]"
              >
                <span>{route.label}</span>
                <span className="font-mono text-xs text-[var(--text-muted)]">
                  {route.path}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {results.length === 0 ? (
          <p className="px-4 py-3 text-sm text-[var(--text-muted)]">
            无匹配页面
          </p>
        ) : null}
      </div>
    </div>
  );
}
