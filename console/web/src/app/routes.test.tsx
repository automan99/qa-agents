import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { App } from './App';
import { ArtifactsPanel } from '../features/artifacts';
import { RunDetailPage, RunListPage } from '../features/run';
import { RulesPage } from '../features/rules';
import { GuidePage } from '../features/guide';
import {
  AgentsCatalogPage,
  ArtifactLibraryPage,
  SkillsCatalogPage,
} from '../features/assets';
import { SettingsPage } from '../features/settings';

function renderUi(ui: ReactElement, route = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('app routes and shell', () => {
  it('marks the run nav item active and renders the run stub', () => {
    renderUi(<App />, '/runs');
    const sidebar = screen.getByRole('navigation', { name: '主导航' });
    const runLink = within(sidebar).getByRole('link', { name: '运行列表' });

    expect(runLink).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: '运行列表' })).toBeInTheDocument();
  });

  it('navigates through the sidebar', () => {
    renderUi(<App />, '/runs');

    fireEvent.click(screen.getByRole('link', { name: '规则' }));

    expect(screen.getByRole('tab', { name: '规则库' })).toBeInTheDocument();
  });

  it('opens the command palette with Meta+K, filters, and navigates on Enter', () => {
    renderUi(<App />, '/runs');

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = screen.getByRole('dialog', { name: '命令面板' });
    expect(within(dialog).getByText('产物库')).toBeInTheDocument();
    expect(within(dialog).getByText('设置')).toBeInTheDocument();

    const input = within(dialog).getByLabelText('搜索页面');
    fireEvent.change(input, { target: { value: '规则' } });
    expect(within(dialog).queryByText('代理')).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('tab', { name: '规则库' })).toBeInTheDocument();
  });

  it('renders the not-found page for unknown routes', () => {
    renderUi(<App />, '/missing');
    expect(screen.getByText('页面不存在')).toBeInTheDocument();
  });

  it('exports every feature stub contract and renders ArtifactsPanel', () => {
    expect(typeof RunListPage).toBe('function');
    expect(typeof RunDetailPage).toBe('function');
    expect(typeof RulesPage).toBe('function');
    expect(typeof GuidePage).toBe('function');
    expect(typeof AgentsCatalogPage).toBe('function');
    expect(typeof SkillsCatalogPage).toBe('function');
    expect(typeof ArtifactLibraryPage).toBe('function');
    expect(typeof SettingsPage).toBe('function');

    renderUi(<ArtifactsPanel projectId="P1" runId="RUN-1" />, '/runs');
    expect(screen.getByText('产物视图尚未接入')).toBeInTheDocument();
  });
});
