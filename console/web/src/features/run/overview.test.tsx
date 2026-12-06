import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import type { RunOverviewView as Overview, RunStatus } from '../../api/types';
import { renderWithProviders } from '../../test/render';
import { RunOverviewView } from './RunOverviewView';

const STATUS: RunStatus = {
  run_id: 'RUN-1',
  project_id: 'P1',
  dag: 'first-design',
  state: 'running',
  current_phase: 'A6',
  active_phases: ['A6'],
  phases: { A6: { status: 'running' } },
  gates: { G1: 'pass', G2: 'pass', G3: 'pass', G4: 'pending' },
  progress: { total_modules: 8, finished_modules: 3, running_modules: ['M-3'] },
  pending_decisions: [],
  decisions: [],
  decision_errors: [],
  last_event_at: '2026-12-06T02:00:00Z',
};

const OVERVIEW: Overview = {
  execution: {
    total: 12,
    passed: 9,
    failed: 3,
    skipped: 0,
    error: 0,
    blocked: 0,
    passRate: 75,
    coverageRate: 58,
    modules: [{ name: '退款流程', total: 5, passed: 4, failed: 1 }],
    failures: [{ caseId: 'TC-2', message: 'assert failed' }],
    reportPaths: [
      'artifacts/execution/report.json',
      'artifacts/execution/junit.xml',
    ],
    startedAt: '2026-12-06T01:40:00Z',
    finishedAt: '2026-12-06T01:42:48Z',
    durationMs: 168000,
  },
  testPoints: { total: 42, covered: 41, notApplicable: 1, uncovered: 0 },
  testCaseCount: 18,
  automationFileCount: 12,
  requirement: null,
  warnings: [],
};

describe('RunOverviewView', () => {
  it('renders current stage, execution, artifact audit, and decisions', () => {
    renderWithProviders(
      <RunOverviewView status={STATUS} overview={OVERVIEW} />,
    );
    expect(screen.getByText('当前阶段')).toBeInTheDocument();
    expect(screen.getByText('3/8')).toBeInTheDocument();
    expect(screen.getByText('门禁明细')).toBeInTheDocument();
    expect(screen.getByText('执行与报告')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('TC-2')).toBeInTheDocument();
    expect(screen.getByText('产物审核')).toBeInTheDocument();
    expect(screen.getByText('42 条')).toBeInTheDocument();
    expect(screen.getByText('待决策事项')).toBeInTheDocument();
  });

  it('shows execution empty state instead of fabricated numbers', () => {
    renderWithProviders(
      <RunOverviewView
        status={STATUS}
        overview={{ ...OVERVIEW, execution: null }}
      />,
    );
    expect(screen.getByText('本次运行还没有执行报告')).toBeInTheDocument();
  });

  it('shows overview warnings instead of hiding them', () => {
    renderWithProviders(
      <RunOverviewView
        status={STATUS}
        overview={{
          ...OVERVIEW,
          execution: null,
          warnings: ['execution-report-ir.json: invalid JSON'],
        }}
      />,
    );
    expect(
      screen.getByText(/execution-report-ir\.json: invalid JSON/),
    ).toBeInTheDocument();
    expect(screen.getByText('本次运行还没有执行报告')).toBeInTheDocument();
  });

  it('shows a load error instead of the empty-report state', () => {
    renderWithProviders(
      <RunOverviewView
        status={STATUS}
        overview={undefined}
        error="运行概览加载失败"
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('运行概览加载失败');
    expect(
      screen.queryByText('本次运行还没有执行报告'),
    ).not.toBeInTheDocument();
  });

  it('does not show the empty-report state while loading', () => {
    renderWithProviders(
      <RunOverviewView status={STATUS} overview={undefined} loading />,
    );
    expect(screen.getByText('加载运行概览')).toBeInTheDocument();
    expect(
      screen.queryByText('本次运行还没有执行报告'),
    ).not.toBeInTheDocument();
  });
});
