import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { App } from './App';
import { ArtifactsPanel } from '../features/artifacts';
import { RunDetailPage, RunListPage } from '../features/run';
import { RulesPage } from '../features/rules';
import { GuidePage } from '../features/guide';
import { ProductPage, RequirementPage } from '../features/product';
import { AgentsCatalogPage, SkillsCatalogPage } from '../features/assets';
import { SettingsPage } from '../features/settings';
import { WorkbenchPage } from '../features/workbench';

const emptyOverview = {
  productRoot: '/product',
  pluginRoot: '/plugin',
  productDirs: {
    cases: 'cases',
    specs: 'specs',
    keywords: 'keywords',
    resources: 'resources',
  },
  branch: 'main',
  lastCommit: null,
  gitAvailable: true,
  uncommittedCount: 0,
  counts: {
    requirements: 0,
    cases: 0,
    scripts: 0,
    designFiles: 0,
    keywordFiles: 0,
    resourceFiles: 0,
  },
  requirements: [],
  warnings: [],
};

const emptyWorkbench = {
  inbox: [],
  running: [],
  completed: [],
  health: { items: [], warnings: [] },
  counts: { pending: 0, running: 0, completed: 0, uncommitted: 0 },
  generatedAt: '2026-12-06T00:00:00Z',
  warnings: [],
};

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
  it('lands on the run list and marks the run nav item active', async () => {
    renderUi(<App />, '/runs');
    const sidebar = screen.getByRole('navigation', { name: '主导航' });
    const runLink = within(sidebar).getByRole('link', { name: '运行' });

    expect(runLink).toHaveAttribute('aria-current', 'page');
    expect(
      await screen.findByRole('heading', { name: '运行列表' }),
    ).toBeInTheDocument();
  });

  it('lands on the workbench and opens the product page from the sidebar', async () => {
    server.use(
      http.get('/api/workbench', () => HttpResponse.json(emptyWorkbench)),
      http.get('/api/product/overview', () =>
        HttpResponse.json(emptyOverview),
      ),
    );
    renderUi(<App />, '/');

    expect(
      await screen.findByRole('heading', { name: '工作台' }),
    ).toBeInTheDocument();
    const sidebar = screen.getByRole('navigation', { name: '主导航' });
    expect(
      within(sidebar).getByRole('link', { name: '工作台' }),
    ).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('link', { name: '产品' }));
    expect(
      await screen.findByRole('heading', { name: '产品' }),
    ).toBeInTheDocument();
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
    expect(within(dialog).queryByText('产物库')).not.toBeInTheDocument();
    expect(within(dialog).getByText('工作台')).toBeInTheDocument();
    expect(within(dialog).getByText('产品')).toBeInTheDocument();
    expect(within(dialog).getByText('设置')).toBeInTheDocument();

    const input = within(dialog).getByLabelText('搜索页面');
    fireEvent.change(input, { target: { value: '规则' } });
    expect(within(dialog).queryByText('产品')).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('tab', { name: '规则库' })).toBeInTheDocument();
  });

  it('renders the not-found page for unknown routes', () => {
    renderUi(<App />, '/missing');
    expect(screen.getByText('页面不存在')).toBeInTheDocument();
  });

  it('uses a full-width content wrapper', () => {
    const { container } = renderUi(<App />, '/runs');
    const wrapper = container.querySelector('main > div');
    expect(wrapper?.className).toContain('w-full');
    expect(wrapper?.className).not.toContain('max-w-[1120px]');
  });

  it('exports every feature page', () => {
    expect(typeof RunListPage).toBe('function');
    expect(typeof RunDetailPage).toBe('function');
    expect(typeof RulesPage).toBe('function');
    expect(typeof GuidePage).toBe('function');
    expect(typeof AgentsCatalogPage).toBe('function');
    expect(typeof SkillsCatalogPage).toBe('function');
    expect(typeof ProductPage).toBe('function');
    expect(typeof RequirementPage).toBe('function');
    expect(typeof WorkbenchPage).toBe('function');
    expect(typeof SettingsPage).toBe('function');
    expect(typeof ArtifactsPanel).toBe('function');
  });
});
