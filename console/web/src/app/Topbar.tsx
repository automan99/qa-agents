import { Search } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { ThemeToggle } from './ThemeToggle';

interface TopbarProps {
  onOpenPalette: () => void;
}

function pageLabel(pathname: string): string {
  if (pathname.startsWith('/workbench')) return '工作台';
  if (pathname.startsWith('/product/requirement')) return '需求详情';
  if (pathname.startsWith('/product')) return '产品';
  if (pathname.startsWith('/runs/')) return '运行详情';
  if (pathname.startsWith('/runs')) return '运行列表';
  if (pathname.startsWith('/guide')) return '帮助';
  if (pathname.startsWith('/agents')) return 'Agent';
  if (pathname.startsWith('/skills')) return '技能';
  if (pathname.startsWith('/rules')) return '规则';
  if (pathname.startsWith('/settings')) return '设置';
  return '工作台';
}

export function Topbar({ onOpenPalette }: TopbarProps) {
  const { pathname } = useLocation();
  const label = pageLabel(pathname);

  return (
    <header className="topbar-glass sticky top-0 z-20 flex h-[52px] items-center justify-between gap-4 border-b border-[var(--border)] px-5 sm:px-8 lg:px-10">
      <div className="min-w-0 truncate text-[12.5px] text-[var(--text-muted)]">
        工作台
        <span className="mx-2 text-[var(--text-faint)]">/</span>
        <span className="font-medium text-[var(--text)]">{label}</span>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label="打开命令面板"
          className="flex h-[30px] w-[210px] items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[11.5px] text-[var(--text-faint)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-muted)]"
        >
          <Search aria-hidden="true" size={13} strokeWidth={1.7} />
          <span className="truncate">搜索页面</span>
          <kbd className="ml-auto rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--text-faint)]">
            ⌘K
          </kbd>
        </button>
        <ThemeToggle />
      </div>
    </header>
  );
}
