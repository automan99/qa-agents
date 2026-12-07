import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { RunListItem, RunSignals } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunListPage } from './RunListPage';

function signals(
  reviews: number,
  decisions: number,
  gates: number,
): RunSignals {
  const todoCount = reviews + decisions + gates;
  return {
    pendingReviews: reviews,
    openDecisions: decisions,
    failedGates: gates,
    todoCount,
    tone: gates > 0 ? 'danger' : todoCount > 0 ? 'warning' : 'normal',
    breakdown: { reviews, decisions, gates },
  };
}

const RUN_1: RunListItem = {
  projectId: 'P1',
  runId: 'RUN-1',
  dag: 'first-design',
  state: 'running',
  currentPhase: 'A5',
  updatedAt: '2026-12-05T10:00:00Z',
  lastEventAt: '2026-12-05T10:00:00Z',
  signals: signals(1, 0, 1),
  hasReport: false,
};

const RUN_2: RunListItem = {
  projectId: 'P1',
  runId: 'RUN-2',
  dag: 'first-design',
  state: 'running',
  currentPhase: 'A5',
  updatedAt: '2026-12-05T09:00:00Z',
  lastEventAt: '2026-12-05T09:00:00Z',
  signals: signals(0, 0, 0),
  hasReport: false,
};

const RUN_3: RunListItem = {
  projectId: 'P2',
  runId: 'RUN-3',
  dag: 'change',
  state: 'passed',
  currentPhase: null,
  updatedAt: '2026-12-04T09:00:00Z',
  lastEventAt: '2026-12-04T09:00:00Z',
  signals: signals(0, 0, 0),
  hasReport: false,
};

function useRuns(items: RunListItem[] = [RUN_1, RUN_2, RUN_3]) {
  server.use(
    http.get('/api/runs', () => HttpResponse.json({ items })),
  );
}

describe('RunListPage signals and filters', () => {
  it('groups by project and shows the merged todo count with its breakdown', async () => {
    useRuns();
    renderWithProviders(<RunListPage />, { route: '/runs' });

    expect(await screen.findByText('P1 · 2 个运行')).toBeInTheDocument();
    expect(screen.getByText('P2 · 1 个运行')).toBeInTheDocument();

    const row = screen.getByRole('link', { name: 'RUN-1' }).closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('2')).toBeInTheDocument();
    expect(
      within(row as HTMLElement).getByTitle('评审 1 · 决策 0 · 门禁 1'),
    ).toBeInTheDocument();
  });

  it('switches to a flat table with a project column', async () => {
    useRuns();
    renderWithProviders(<RunListPage />, { route: '/runs' });

    await screen.findByText('P1 · 2 个运行');
    fireEvent.click(screen.getByRole('button', { name: '平铺' }));

    expect(
      screen.getByRole('columnheader', { name: '项目' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('P1').length).toBeGreaterThan(0);
  });

  it('filters to runs with todos, by project, and by search', async () => {
    useRuns();
    renderWithProviders(<RunListPage />, { route: '/runs' });

    await screen.findByText('RUN-1');
    fireEvent.click(screen.getByLabelText('只看有待办'));
    expect(screen.queryByText('RUN-2')).not.toBeInTheDocument();
    expect(screen.queryByText('RUN-3')).not.toBeInTheDocument();
    expect(screen.getByText('RUN-1')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('只看有待办'));
    fireEvent.change(screen.getByLabelText('项目筛选'), {
      target: { value: 'P2' },
    });
    expect(screen.queryByText('RUN-1')).not.toBeInTheDocument();
    expect(screen.getByText('RUN-3')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('项目筛选'), {
      target: { value: 'all' },
    });
    fireEvent.change(screen.getByLabelText('搜索运行'), {
      target: { value: 'RUN-3' },
    });
    expect(screen.queryByText('RUN-1')).not.toBeInTheDocument();
    expect(screen.getByText('RUN-3')).toBeInTheDocument();
  });

  it('combines state, DAG, and phase filters', async () => {
    useRuns();
    renderWithProviders(<RunListPage />, { route: '/runs' });
    await screen.findByText('RUN-1');

    fireEvent.change(screen.getByLabelText('状态筛选'), {
      target: { value: 'passed' },
    });
    expect(screen.queryByText('RUN-1')).not.toBeInTheDocument();
    expect(screen.getByText('RUN-3')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('状态筛选'), {
      target: { value: 'all' },
    });
    fireEvent.change(screen.getByLabelText('DAG 筛选'), {
      target: { value: 'change' },
    });
    expect(screen.queryByText('RUN-1')).not.toBeInTheDocument();
    expect(screen.getByText('RUN-3')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('DAG 筛选'), {
      target: { value: 'all' },
    });
    fireEvent.change(screen.getByLabelText('阶段筛选'), {
      target: { value: 'A5' },
    });
    expect(screen.queryByText('RUN-3')).not.toBeInTheDocument();
    expect(screen.getByText('RUN-1')).toBeInTheDocument();
  });

  it('renders an empty state without a fake new-run action', async () => {
    useRuns([]);
    renderWithProviders(<RunListPage />, { route: '/runs' });

    expect(await screen.findByText('暂无运行')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '新建运行' }),
    ).not.toBeInTheDocument();
  });
});
