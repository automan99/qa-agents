import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';

function renderApp() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('App shell', () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.dataset.theme = 'dark';
  });

  it('renders the sidebar navigation with the four top-level groups', () => {
    renderApp();
    const sidebar = screen.getByRole('navigation', { name: '主导航' });
    for (const label of ['指引', '运行', '资产', '设置']) {
      expect(within(sidebar).getByText(label)).toBeInTheDocument();
    }
  });

  it('defaults to dark and toggles to light', () => {
    renderApp();
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: '切换到浅色主题' }));

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('atd-theme')).toBe('light');
  });
});
