import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { Route, Routes, useLocation, useParams } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import type { RunListItem, RunStatus } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunDetailPage } from './RunDetailPage';
import { RunListPage } from './RunListPage';

const RUN_1: RunListItem = {
  projectId: 'P1',
  runId: 'RUN-1',
  dag: 'first-design',
  state: 'running',
  currentPhase: 'A5',
  updatedAt: '2026-12-04T10:00:00Z',
  lastEventAt: '2026-12-04T10:00:00Z',
  signals: null,
  hasReport: true,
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
  hasReport: false,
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

  it('shows the report link only for runs with a report', async () => {
    server.use(
      http.get('/api/runs', () =>
        HttpResponse.json({ items: [RUN_1, RUN_2] }),
      ),
    );

    renderList();

    const run1Row = (
      await screen.findByRole('link', { name: 'RUN-1' })
    ).closest('tr');
    expect(run1Row).not.toBeNull();
    expect(
      within(run1Row as HTMLElement).getByRole('link', { name: '报告' }),
    ).toHaveAttribute('href', '/runs/P1/RUN-1/report');

    const run2Row = screen.getByRole('link', { name: 'RUN-2' }).closest('tr');
    expect(run2Row).not.toBeNull();
    expect(
      within(run2Row as HTMLElement).queryByRole('link', { name: '报告' }),
    ).not.toBeInTheDocument();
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

  it('paginates long run lists while keeping per-project totals', async () => {
    const runs: RunListItem[] = Array.from({ length: 25 }, (_, index) => ({
      ...RUN_1,
      runId: `RUN-${String(index + 1).padStart(2, '0')}`,
    }));
    server.use(
      http.get('/api/runs', () => HttpResponse.json({ items: runs })),
    );

    renderList();

    expect(
      await screen.findByRole('link', { name: 'RUN-01' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'RUN-21' })).not.toBeInTheDocument();
    expect(screen.getByText('共 25 条')).toBeInTheDocument();
    expect(screen.getByText('P1 · 25 个运行')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(screen.getByRole('link', { name: 'RUN-21' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'RUN-01' })).not.toBeInTheDocument();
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
  it('renders the prototype tabs, stage ribbon, and header actions', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
      http.get('/api/runs/P1/RUN-1/overview', () =>
        HttpResponse.json({
          execution: null,
          testPoints: null,
          testCaseCount: null,
          automationFileCount: null,
          requirement: { path: '交易/退款', name: '退款' },
          warnings: [],
        }),
      ),
      http.get('/api/capabilities', () =>
        HttpResponse.json({
          pipelines: [
            {
              id: 'first-design',
              description: '',
              phases: [
                {
                  id: 'A1',
                  name: 'requirement-analysis',
                  agent: 'a',
                  dependsOn: [],
                  gates: ['G1'],
                },
                {
                  id: 'A5',
                  name: 'test-point-design',
                  agent: 'b',
                  dependsOn: ['A1'],
                  gates: ['G3'],
                },
              ],
            },
          ],
          skills: [],
          methods: [],
          agents: [],
          rulesSummary: { total: 0, byScope: {}, byType: {} },
        }),
      ),
    );

    renderDetail('/runs/P1/RUN-1');

    expect(
      await screen.findByRole('heading', { name: 'RUN-1' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/DAG：first-design/)).toBeInTheDocument();
    expect(screen.getByText(/最近更新/)).toBeInTheDocument();
    for (const label of ['概览', '报告', '评审', '产物', '门禁', '日志']) {
      expect(
        await screen.findByRole('tab', { name: label }),
      ).toBeInTheDocument();
    }
    expect(screen.queryByRole('tab', { name: '代理' })).not.toBeInTheDocument();
    expect(await screen.findByText('A1 需求分析')).toBeInTheDocument();
    expect(screen.getByText('A5 测试点设计')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '打开需求' })).toHaveAttribute(
      'href',
      '/product/requirement?path=%E4%BA%A4%E6%98%93%2F%E9%80%80%E6%AC%BE',
    );
    expect(
      screen.getByRole('button', { name: '复制继续命令' }),
    ).toBeInTheDocument();
  });

  it('routes each tab under the run path', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
      http.get('/api/runs/P1/RUN-1/artifacts', () =>
        HttpResponse.json({
          items: [
            {
              key: 'test-point-ir.json',
              file: 'test-point-ir.json',
              artifactType: 'test_point_ir',
              size: 1024,
              modifiedAt: '2026-12-06T01:00:00Z',
            },
          ],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/views/test-points', () =>
        HttpResponse.json({ kind: 'test_points', items: [] }),
      ),
      http.get('/api/runs/P1/RUN-1/views/test-cases', () =>
        HttpResponse.json({ kind: 'test_cases', items: [] }),
      ),
    );

    renderDetail('/runs/P1/RUN-1');

    fireEvent.click(await screen.findByRole('tab', { name: '产物' }));

    expect(await screen.findByText('运行产物')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '产物' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('routes to the report tab and renders the report title', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
      http.get('/api/runs/P1/RUN-1/reports', () =>
        HttpResponse.json({
          items: [
            {
              kind: 'design',
              title: '测试设计报告',
              filename: 'test-design-report.md',
              available: true,
              generatedAt: '2026-12-07T02:00:00Z',
              gateId: 'G5',
            },
          ],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/reports/design', () =>
        HttpResponse.json({
          kind: 'design',
          title: '测试设计报告',
          filename: 'test-design-report.md',
          available: true,
          generatedAt: '2026-12-07T02:00:00Z',
          gateId: 'G5',
          markdown: '# 测试设计报告\n\n内容',
        }),
      ),
    );

    renderDetail('/runs/P1/RUN-1/report');

    expect(await screen.findByRole('tab', { name: '报告' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByText('内容')).toBeInTheDocument();
  });

  it('shows the waiver tab and routes to it when the run has waivers', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({
          ...runStatus(),
          runDir: '/tmp/run-1',
          has_waivers: true,
        }),
      ),
      http.get('/api/runs/P1/RUN-1/waivers', () =>
        HttpResponse.json({
          exists: false,
          requests: [],
          counts: { total: 0, signed: 0, pending: 0, byRisk: {} },
          ledger: null,
          reviewOnly: [],
          checks: [],
          signed: { exists: false, total: 0, waiverIds: [], signedAt: null },
          command: {
            cwd: '/product',
            runDir: '.atd/projects/P1/runs/RUN-1',
            cli: 'node /plugin/tools/atd/cli.js',
            lines: [],
            notes: [],
            instructionsPath: null,
          },
          warnings: [],
        }),
      ),
    );

    renderDetail('/runs/P1/RUN-1');

    fireEvent.click(await screen.findByRole('tab', { name: '豁免' }));

    expect(await screen.findByText('暂无待签豁免')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '豁免' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('redirects the legacy stage URL to overview', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
      http.get('/api/capabilities', () =>
        HttpResponse.json({
          pipelines: [],
          skills: [],
          methods: [],
          agents: [],
          rulesSummary: { total: 0, byScope: {}, byType: {} },
        }),
      ),
    );

    renderDetail('/runs/P1/RUN-1/stage');
    expect(
      await screen.findByRole('tab', { name: '概览' }),
    ).toHaveAttribute('aria-selected', 'true');
  });

  it('redirects the removed agents URL to overview', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
      http.get('/api/capabilities', () =>
        HttpResponse.json({
          pipelines: [],
          skills: [],
          methods: [],
          agents: [],
          rulesSummary: { total: 0, byScope: {}, byType: {} },
        }),
      ),
    );

    renderDetail('/runs/P1/RUN-1/agents');
    expect(
      await screen.findByRole('tab', { name: '概览' }),
    ).toHaveAttribute('aria-selected', 'true');
  });

  it('renders the unknown-view state for an unrecognized segment', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({ ...runStatus(), runDir: '/tmp/run-1' }),
      ),
    );

    renderDetail('/runs/P1/RUN-1/nope');
    expect(await screen.findByText('未知视图')).toBeInTheDocument();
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
