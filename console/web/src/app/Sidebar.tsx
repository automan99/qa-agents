import { NavLink } from 'react-router-dom';

interface NavItem {
  to: string;
  label: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const GROUPS: NavGroup[] = [
  {
    label: '概览',
    items: [{ to: '/', label: '指引' }],
  },
  {
    label: '运行',
    items: [{ to: '/runs', label: '运行列表' }],
  },
  {
    label: '资产',
    items: [
      { to: '/artifacts', label: '产物库' },
      { to: '/agents', label: '代理' },
      { to: '/skills', label: '技能' },
      { to: '/rules', label: '规则' },
    ],
  },
];

function linkClass({ isActive }: { isActive: boolean }): string {
  return [
    'block rounded-[var(--radius)] px-3 py-2 text-sm transition-colors',
    isActive
      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
      : 'text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]',
  ].join(' ');
}

export function Sidebar() {
  return (
    <aside className="flex w-[var(--sidebar-width)] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)]">
      <div className="px-4 py-4">
        <p className="text-sm font-semibold">ATD Console</p>
        <p className="text-xs text-[var(--text-muted)]">验收测试设计</p>
      </div>
      <nav aria-label="主导航" className="flex flex-1 flex-col gap-6 p-4">
        {GROUPS.map((group) => (
          <div key={group.label}>
            <p className="px-3 text-xs font-semibold tracking-wide text-[var(--text-muted)]">
              {group.label}
            </p>
            <ul className="mt-2 space-y-1">
              {group.items.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.to === '/'}
                    className={linkClass}
                  >
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <div className="mt-auto border-t border-[var(--border)] pt-4">
          <NavLink to="/settings" className={linkClass}>
            设置
          </NavLink>
        </div>
      </nav>
    </aside>
  );
}
