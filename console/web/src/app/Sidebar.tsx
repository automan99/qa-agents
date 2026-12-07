import {
  BookOpen,
  Compass,
  Layers,
  LayoutDashboard,
  ListChecks,
  Play,
  Settings2,
  Users,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import { getAuthMe, logout } from '../api/endpoints';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const GROUPS: NavGroup[] = [
  {
    label: '工作',
    items: [
      { to: '/workbench', label: '工作台', icon: LayoutDashboard },
      { to: '/runs', label: '运行', icon: Play },
      { to: '/product', label: '产品', icon: Layers },
    ],
  },
  {
    label: '能力',
    items: [
      { to: '/agents', label: 'Agent', icon: Users },
      { to: '/skills', label: '技能', icon: BookOpen },
      { to: '/rules', label: '规则', icon: ListChecks },
    ],
  },
  {
    label: '帮助',
    items: [{ to: '/guide', label: '指引', icon: Compass }],
  },
];

function linkClass({ isActive }: { isActive: boolean }): string {
  return [
    'inline-flex h-[34px] items-center gap-2.5 rounded-[9px] border px-2.5 text-[13px] transition-colors',
    isActive
      ? 'border-[var(--border)] bg-[var(--surface)] font-medium text-[var(--text)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
      : 'border-transparent text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]',
  ].join(' ');
}

function NavRow({ item }: { item: NavItem }) {
  const Icon = item.icon;
  return (
    <NavLink to={item.to} end={item.to === '/'} className={linkClass}>
      <Icon aria-hidden="true" size={16} strokeWidth={1.6} />
      <span className="truncate">{item.label}</span>
    </NavLink>
  );
}

function SidebarUser() {
  const me = useQuery({ queryKey: ['auth-me'], queryFn: getAuthMe });
  const user = me.data?.user ?? null;
  const [busy, setBusy] = useState(false);

  async function handleLogout(): Promise<void> {
    setBusy(true);
    try {
      await logout();
      window.location.assign('/');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 flex items-center gap-2 px-2.5 py-1 text-[10.5px] text-[var(--text-muted)]">
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
      <span className="truncate">{user?.name ?? '本地实例'}</span>
      {user ? (
        <button
          type="button"
          onClick={() => void handleLogout()}
          disabled={busy}
          className="ml-auto hover:text-[var(--text)]"
          aria-label="退出登录"
        >
          退出
        </button>
      ) : (
        <span className="ml-auto grid h-6 w-6 place-items-center rounded-full bg-[var(--text)] text-[9px] font-semibold text-[var(--bg)]">
          AT
        </span>
      )}
    </div>
  );
}

export function Sidebar() {
  return (
    <aside className="sticky top-0 flex h-screen w-[var(--sidebar-width)] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--sidebar)] px-3 py-4">
      <div className="flex items-center gap-2.5 px-2 pb-5">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-[var(--accent)] text-[13px] font-semibold text-white">
          灵
        </div>
        <div className="min-w-0">
          <p className="truncate text-[13px] font-semibold tracking-[-0.01em]">
            灵测平台
          </p>
          <p className="truncate text-[10.5px] text-[var(--text-muted)]">
            本地工作台
          </p>
        </div>
      </div>

      <WorkspaceSwitcher />

      <nav aria-label="主导航" className="flex flex-1 flex-col gap-5">
        {GROUPS.map((group) => (
          <div key={group.label}>
            <p className="px-2.5 pb-1.5 text-[10px] font-medium tracking-[0.04em] text-[var(--text-faint)]">
              {group.label}
            </p>
            <ul className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <li key={item.to}>
                  <NavRow item={item} />
                </li>
              ))}
            </ul>
          </div>
        ))}
        <div className="mt-auto border-t border-[var(--border)] pt-3">
          <NavLink
            to="/settings"
            className={linkClass}
            aria-label="设置"
          >
            <Settings2 aria-hidden="true" size={16} strokeWidth={1.6} />
            <span className="truncate">设置</span>
          </NavLink>
          <SidebarUser />
        </div>
      </nav>
    </aside>
  );
}
