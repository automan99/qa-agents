import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes, useLocation, useParams } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import type { RunListItem, RunStatus } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunDetailPage } from './RunDetailPage';
import { RunListPage } from './RunListPage';

vi.mock('../artifacts', () => ({
  ArtifactsPanel: () => <div>artifact panel test double</div>,
}));

const RUN_1: RunListItem = {
  projectId: 'P1',
  runId: 'RUN-1',
  dag: 'first-design',
  state: 'running',
  currentPhase: 'A5',
  updatedAt: '2026-12-04T10:00:00Z',
  lastEventAt: '2026-12-04T10:00:00Z',
  signals: null,
};

const RUN_2: RunListItem = {
  projectId: 'P1',
  runId: 'RUN-2',
  dag: 'change',
  state: 'passed',
  currentPhase: null,
  updatedAt: '2026-12-04T09:00:00Z',
  lastEventAt: '2026-12-04T09:00:00Z',
  signals: null,
};

function runStatus(overrides: Partial<RunStatus> = {}): RunStatus {
  return {
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    state: 'running',
    current_phase: 'A5',
    active_phases: ['A5'],
    phases: {
      A1: { status: 'passed' },
      A2: { status: 'passed' },
      A3: { status: 'passed' },
      A4: { status: 'passed' },
      A5: { status: 'running' },
    },
    gates: { G1: 'pass', G3: 'running' },
    progress: {
      total_modules: 8,
      finished_modules: 3,
      running_modules: ['M-3'],
    },
    pending_decisions: [],
    decisions: [],
    decision_errors: [],
    last_event_at: '2026-12-04T10:00:00Z',
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  const { projectId, runId } = useParams();
  return (
    <span>
      位置：{location.pathname} 运行：{projectId}/{runId}
    </span>
  );
}

function renderList() {
  return renderWithProviders(
    <Routes>
      <Route path="/runs" element={<RunListPage />} />
      <Route path="/runs/:projectId/:runId/*" element={<LocationProbe />} />
    </Routes>,
    { route: '/runs' },
  );
}

function renderDetail(route: string) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/runs/:projectId/:runId/*"
        element={<RunDetailPage />}
      />
    </Routes>,
    { route },
  );
}

describe('RunListPage', () => {
  it('shows run ids and status labels from the API', async () => {
    server.use(
      http.get('/api/runs', () =>
        HttpResponse.json({ items: [RUN_1, RUN_2] }),
      ),
    );

    renderList();

    expect(await screen.findByText('RUN-1')).toBeInTheDocument();
    expect(screen.getByText('RUN-2')).toBeInTheDocument();
    expect(screen.getAllByText('进行中').length).toBeGreaterThan(0);
    expect(screen.getAllByText('通过').length).toBeGreaterThan(0);
  });

  it('navigates to the run detail path when a run is clicked', async () => {
    server.use(
      http.get('/api/runs', () =>
        HttpResponse.json({ items: [RUN_1, RUN_2] }),
      ),
    );

    renderList();

    fireEvent.click(await screen.findByRole('link', { name: 'RUN-1' }));

    expect(
      await screen.findByText('位置：/runs/P1/RUN-1 运行：P1/RUN-1'),
    ).toBeInTheDocument();
  });

  it('renders an empty state without a fake new-run action', async () => {
    server.use(http.get('/api/runs', () => HttpResponse.json({ items: [] })));

    renderList();

    expect(await screen.findByText('暂无运行')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '新建运行' }),
    ).not.toBeInTheDocument();
  });

  it('renders the server message when the list request fails', async () => {
    server.use(
      http.get('/api/runs', () =>
        HttpResponse.json(
          { error: 'internal_error', message: '运行索引不可用' },
          { status: 500 },
        ),
      ),
    );

    renderList();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '运行索引不可用',
    );
  });
});

describe('RunDetailPage', () => {
  it('renders the header and all four tab buttons', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
    );

    renderDetail('/runs/P1/RUN-1');

    expect(await screen.findByRole('heading', { name: 'RUN-1' })).toBeInTheDocument();
    expect(screen.getByText(/DAG：first-design/)).toBeInTheDocument();
    expect(screen.getAllByText('进行中').length).toBeGreaterThan(0);
    expect(screen.getByText(/最近更新/)).toBeInTheDocument();
    expect(screen.getAllByText(/A5/).length).toBeGreaterThan(0);

    for (const label of ['阶段', '代理', '产物', '日志']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
  });

  it('routes each tab under the run path', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
    );

    renderDetail('/runs/P1/RUN-1');

    fireEvent.click(await screen.findByRole('tab', { name: '产物' }));

    expect(
      await screen.findByText('artifact panel test double'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('tab', { name: '产物' }),
    ).toHaveAttribute('aria-selected', 'true');
  });

  it('renders the server message for a missing run (404)', async () => {
    server.use(
      http.get('/api/runs/P1/MISSING', () =>
        HttpResponse.json(
          { error: 'run_not_found', message: '运行不存在' },
          { status: 404 },
        ),
      ),
    );

    renderDetail('/runs/P1/MISSING');

    expect(await screen.findByRole('alert')).toHaveTextContent('运行不存在');
  });

  it('renders the server message for a run conflict (409)', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-9', () =>
        HttpResponse.json(
          { error: 'run_conflict', message: '运行状态冲突，请刷新后重试' },
          { status: 409 },
        ),
      ),
    );

    renderDetail('/runs/P1/RUN-9');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '运行状态冲突，请刷新后重试',
    );
  });
});
