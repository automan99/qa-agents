import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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
  it('renders the sidebar navigation with the four top-level groups', () => {
    renderApp();
    const sidebar = screen.getByRole('navigation', { name: '主导航' });
    for (const label of ['指引', '运行', '资产', '设置']) {
      expect(within(sidebar).getByText(label)).toBeInTheDocument();
    }
  });
});
