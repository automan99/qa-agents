import { describe, expect, it } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { App } from './App';

const alpha = {
  id: '/work/alpha',
  name: 'alpha',
  productRoot: '/work/alpha',
  addedAt: '2026-12-06T00:00:00.000Z',
};
const beta = {
  id: '/work/beta',
  name: 'beta',
  productRoot: '/work/beta',
  addedAt: '2026-12-06T00:00:00.000Z',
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

interface Call {
  method: string;
  body: unknown;
}

function renderApp(route = '/runs') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function installWorkspaceApi(): Call[] {
  const calls: Call[] = [];
  server.use(
    http.get('/api/workspaces', () =>
      HttpResponse.json({ items: [alpha, beta], activeId: alpha.id }),
    ),
    http.get('/api/workbench', () => HttpResponse.json(emptyWorkbench)),
    http.put('/api/workspaces/active', async ({ request }) => {
      const body = (await request.json()) as { id: string };
      calls.push({ method: 'PUT', body });
      const items = [alpha, beta].map((item) => ({
        ...item,
        active: item.id === body.id,
      }));
      return HttpResponse.json({ items, activeId: body.id });
    }),
    http.post('/api/workspaces', async ({ request }) => {
      const body = (await request.json()) as { path: string };
      calls.push({ method: 'POST', body });
      const added = {
        id: body.path,
        name: body.path.split('/').filter(Boolean).at(-1) ?? body.path,
        productRoot: body.path,
        addedAt: '2026-12-06T00:00:00.000Z',
      };
      const items = [alpha, beta, added].map((item) => ({
        ...item,
        active: item.id === added.id,
      }));
      return HttpResponse.json({ items, activeId: added.id });
    }),
    http.get('/api/fs/dirs', ({ request }) => {
      const path = new URL(request.url).searchParams.get('path') ?? '';
      if (path === '') {
        return HttpResponse.json({
          path: '/home/me',
          parent: '/home',
          entries: [{ name: 'projects', path: '/home/me/projects' }],
          truncated: false,
        });
      }
      if (path === '/home/me/projects') {
        return HttpResponse.json({
          path,
          parent: '/home/me',
          entries: [
            { name: 'gamma', path: '/home/me/projects/gamma' },
            { name: 'delta', path: '/home/me/projects/delta' },
          ],
          truncated: false,
        });
      }
      if (path === '/srv/atd') {
        return HttpResponse.json({
          path,
          parent: '/srv',
          entries: [{ name: 'project-x', path: '/srv/atd/project-x' }],
          truncated: false,
        });
      }
      return HttpResponse.json({
        path,
        parent: '/',
        entries: [],
        truncated: false,
      });
    }),
  );
  return calls;
}

describe('sidebar workspace switcher', () => {
  it('shows the active workspace name above the navigation', async () => {
    installWorkspaceApi();
    renderApp();

    const switcher = await screen.findByRole('button', {
      name: '切换工作区，当前 alpha',
    });
    expect(switcher).toBeInTheDocument();
  });

  it('switches to another workspace and returns to the workbench', async () => {
    const calls = installWorkspaceApi();
    renderApp();

    fireEvent.click(
      await screen.findByRole('button', {
        name: '切换工作区，当前 alpha',
      }),
    );
    const menu = screen.getByRole('menu', { name: '工作区列表' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /beta/ }));

    await waitFor(() => {
      expect(calls).toContainEqual({ method: 'PUT', body: { id: beta.id } });
    });
    expect(
      await screen.findByRole('heading', { name: '工作台' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', {
        name: '切换工作区，当前 beta',
      }),
    ).toBeInTheDocument();
  });

  it('opens a workspace by browsing a directory', async () => {
    const calls = installWorkspaceApi();
    renderApp();

    fireEvent.click(
      await screen.findByRole('button', { name: '打开工作区' }),
    );
    const dialog = await screen.findByRole('dialog', { name: '打开工作区' });
    expect(
      within(dialog).getByText('选择一个仓库目录，打开该工作区。'),
    ).toBeInTheDocument();
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'projects' }),
    );
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'gamma' }),
    );
    await within(dialog).findByText('没有子目录');
    fireEvent.click(
      within(dialog).getByRole('button', { name: '打开此目录' }),
    );

    await waitFor(() => {
      expect(calls).toContainEqual({
        method: 'POST',
        body: { path: '/home/me/projects/gamma' },
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: '打开工作区' }),
      ).not.toBeInTheDocument();
    });
    expect(
      await screen.findByRole('heading', { name: '工作台' }),
    ).toBeInTheDocument();
  });

  it('accepts a typed directory path', async () => {
    installWorkspaceApi();
    renderApp();

    fireEvent.click(
      await screen.findByRole('button', { name: '打开工作区' }),
    );
    const dialog = await screen.findByRole('dialog', { name: '打开工作区' });
    await within(dialog).findByRole('button', { name: 'projects' });

    fireEvent.change(within(dialog).getByLabelText('目录路径'), {
      target: { value: '/srv/atd' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '前往' }));

    expect(
      await within(dialog).findByRole('button', { name: 'project-x' }),
    ).toBeInTheDocument();
  });

  it('shows an error and disables opening when a directory cannot be read', async () => {
    installWorkspaceApi();
    renderApp();

    fireEvent.click(
      await screen.findByRole('button', { name: '打开工作区' }),
    );
    const dialog = await screen.findByRole('dialog', { name: '打开工作区' });
    await within(dialog).findByRole('button', { name: 'projects' });

    server.use(
      http.get('/api/fs/dirs', () =>
        HttpResponse.json(
          { error: 'not_found', message: '目录不存在' },
          { status: 404 },
        ),
      ),
    );
    fireEvent.change(within(dialog).getByLabelText('目录路径'), {
      target: { value: '/missing' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '前往' }));

    expect(await within(dialog).findByText('目录不存在')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: '打开此目录' }),
    ).toBeDisabled();
  });
});
