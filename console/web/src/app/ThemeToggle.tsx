import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

type Theme = 'dark' | 'light';

function readTheme(): Theme {
  try {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('atd-theme', theme);
    } catch {
      // Storage can be unavailable in private or sandboxed contexts.
    }
  }, [theme]);

  const next = theme === 'dark' ? 'light' : 'dark';

  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      aria-label={`切换到${next === 'dark' ? '深色' : '浅色'}主题`}
      title={`切换到${next === 'dark' ? '深色' : '浅色'}主题`}
      className="grid h-8 w-8 place-items-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
    >
      {theme === 'dark' ? (
        <Sun aria-hidden="true" size={15} strokeWidth={1.7} />
      ) : (
        <Moon aria-hidden="true" size={15} strokeWidth={1.7} />
      )}
    </button>
  );
}
