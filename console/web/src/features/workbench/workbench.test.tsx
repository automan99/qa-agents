import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { WorkbenchPage } from './WorkbenchPage';

const VIEW = {
  inbox: [
    {
      id: 'gate:P1/RUN-1',
      kind: 'gate',
      projectId: 'P1',
      runId: 'RUN-1',
      dag: 'first-design',
      phase: 'A5',
      count: 1,
      reason: 'G3 未通过',
      href: '/runs/P1/RUN-1/stage',
      tone: 'danger',
      updatedAt: '2026-12-05T10:00:00Z',
    },
    {
      id: 'decision:P1/RUN-1',
      kind: 'decision',
      projectId: 'P1',
      runId: 'RUN-1',
      dag: 'first-design',
      phase: 'A5',
      count: 2,
      reason: '有 2 个决策等你回答',
      href: '/runs/P1/RUN-1/stage',
      tone: 'warning',
      updatedAt: '2026-12-05T09:00:00Z',
    },
    {
      id: 'review:P1/RUN-1',
      kind: 'review',
      projectId: 'P1',
      runId: 'RUN-1',
      dag: 'first-design',
      phase: 'A8',
      count: 1,
      reason: '有 1 个阶段等待人工评审',
      href: '/runs/P1/RUN-1/review',
      tone: 'warning',
      updatedAt: '2026-12-05T08:00:00Z',
    },
  ],
  running: [
    {
      projectId: 'P1',
      runId: 'RUN-1',
      dag: 'first-design',
      state: 'running',
      currentPhase: 'A5',
      progress: {
        totalModules: 8,
        finishedModules: 3,
        runningModules: [],
      },
      lastEventAt: '2026-12-05T10:00:00Z',
    },
  ],
  completed: [
    {
      projectId: 'P2',
      runId: 'RUN-2',
      dag: 'change',
      state: 'passed',
      completedAt: '2026-12-04T10:00:00Z',
      hasReport: true,
    },
  ],
  health: {
    items: [
      {
        id: 'missing_design',
        kind: 'missing_design',
        label: '2 个需求缺少设计文档',
        count: 2,
        href: '/product?tab=health',
      },
      {
        id: 'unlinked_scripts',
        kind: 'unlinked_scripts',
        label: '1 个脚本未关联用例',
        count: 1,
        href: '/product?tab=health',
      },
    ],
    warnings: [],
  },
  counts: { pending: 3, running: 1, completed: 1, uncommitted: 0 },
  generatedAt: '2026-12-06T00:00:00Z',
  warnings: [],
};

function LocationProbe() {
  const location = useLocation();
  return <span>位置：{location.pathname}</span>;
}

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/workbench" element={<WorkbenchPage />} />
      <Route path="/runs/:projectId/:runId/*" element={<LocationProbe />} />
    </Routes>,
    { route: '/workbench' },
  );
}

describe('WorkbenchPage', () => {
  it('renders counts, inbox, running, completed, and health', async () => {
    server.use(http.get('/api/workbench', () => HttpResponse.json(VIEW)));
    renderPage();

    expect(
      await screen.findByRole('heading', { name: '工作台' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('等你处理').length).toBeGreaterThan(0);
    expect(screen.getAllByText('进行中').length).toBeGreaterThan(0);
    expect(screen.getAllByText('已完成').length).toBeGreaterThan(0);
    expect(screen.getByText('未提交文件')).toBeInTheDocument();

    expect(screen.getByText('G3 未通过')).toBeInTheDocument();
    expect(screen.getByText('有 2 个决策等你回答')).toBeInTheDocument();
    expect(screen.getByText('有 1 个阶段等待人工评审')).toBeInTheDocument();
    expect(screen.getByText('3 / 8 模块')).toBeInTheDocument();
    expect(screen.getByText('RUN-2')).toBeInTheDocument();
    expect(screen.getByText('2 个需求缺少设计文档')).toBeInTheDocument();
    expect(screen.getByText('1 个脚本未关联用例')).toBeInTheDocument();
  });

  it('links a completed run with a report to its report view', async () => {
    server.use(http.get('/api/workbench', () => HttpResponse.json(VIEW)));
    renderPage();

    expect(await screen.findByText('RUN-2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '报告' })).toHaveAttribute(
      'href',
      '/runs/P2/RUN-2/report',
    );
  });

  it('navigates a gate item to the run stage view', async () => {
    server.use(http.get('/api/workbench', () => HttpResponse.json(VIEW)));
    renderPage();

    const link = await screen.findByRole('link', { name: /G3 未通过/ });
    fireEvent.click(link);

    expect(
      await screen.findByText('位置：/runs/P1/RUN-1/stage'),
    ).toBeInTheDocument();
  });

  it('shows an empty inbox and keeps entering runs reachable', async () => {
    server.use(
      http.get('/api/workbench', () =>
        HttpResponse.json({
          ...VIEW,
          inbox: [],
          running: [],
          completed: [],
          health: { items: [], warnings: [] },
          counts: { pending: 0, running: 0, completed: 0, uncommitted: 0 },
        }),
      ),
    );
    renderPage();

    expect(
      await screen.findByText('当前没有需要你处理的事项'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: '查看进行中运行' }),
    ).toHaveAttribute('href', '/runs');
  });
});
