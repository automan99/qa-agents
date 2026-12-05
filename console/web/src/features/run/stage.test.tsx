import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import type { RunStatus } from '../../api/types';
import { renderWithProviders } from '../../test/render';
import { RunStageView } from './RunStageView';

function runStatus(overrides: Partial<RunStatus> = {}): RunStatus {
  const base: RunStatus = {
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
    pending_decisions: [
      { source: '需求歧义', message: '请确认退款时限', id: 'D-1' },
    ],
    decisions: [],
    decision_errors: [],
    last_event_at: '2026-12-04T10:00:00Z',
  };
  return { ...base, ...overrides };
}

describe('RunStageView timeline', () => {
  it('renders phase statuses as text labels', () => {
    renderWithProviders(<RunStageView status={runStatus()} />);

    const timeline = screen.getByRole('list', { name: '阶段时间线' });
    expect(
      within(timeline).getByRole('listitem', { name: 'A1 通过' }),
    ).toBeInTheDocument();
    expect(
      within(timeline).getByRole('listitem', { name: 'A5 进行中' }),
    ).toBeInTheDocument();
    expect(
      within(timeline).getByRole('listitem', { name: 'A6 待定' }),
    ).toBeInTheDocument();
    expect(
      within(timeline).getByRole('listitem', { name: 'A9 待定' }),
    ).toBeInTheDocument();
  });

  it('renders gates with their status text', () => {
    renderWithProviders(<RunStageView status={runStatus()} />);

    expect(screen.getByText('G1 通过')).toBeInTheDocument();
    expect(screen.getByText('G3 进行中')).toBeInTheDocument();
    expect(screen.getByText('G2 待定')).toBeInTheDocument();
  });

  it('renders the current phase with agent, module progress, and last event', () => {
    const status = runStatus();
    // Legacy producers may add an agent name to a phase record.
    (status.phases.A5 as Record<string, unknown>).agent = '测试设计代理';

    renderWithProviders(<RunStageView status={status} />);

    const card = screen
      .getByRole('heading', { name: '当前阶段' })
      .closest('section');
    expect(card).not.toBeNull();
    const phaseCard = within(card as HTMLElement);
    expect(phaseCard.getByText('A5')).toBeInTheDocument();
    expect(phaseCard.getByText('测试设计代理')).toBeInTheDocument();
    expect(phaseCard.getByText(/3\/8/)).toBeInTheDocument();
    expect(phaseCard.getByText(/最近事件/)).toBeInTheDocument();
  });

  it('renders structured decisions and legacy blockers', () => {
    const status = runStatus({
      decisions: [
        {
          schema_version: '1.0', decision_id: 'DEC-1', run_id: 'RUN-1',
          project_id: 'P1', phase: 'A5', agent: null, kind: 'clarify',
          question: '请确认退款时限', context: null,
          options: [{ id: '7d', label: '7 天' }],
          allow_custom: true, blocking: true, dedupe_key: null,
          source_refs: [], status: 'open', answer: null,
          answered_via: null, answered_by: null,
          created_at: '2026-12-04T10:00:00Z', answered_at: null,
          expires_at: null, consumed_at: null,
        },
      ],
      pending_decisions: [
        { source: '需求歧义', message: '其他阻塞', id: 'D-1' },
      ],
    });

    renderWithProviders(<RunStageView status={status} />);

    expect(screen.getByText('请确认退款时限')).toBeInTheDocument();
    expect(
      screen.getByRole('list', { name: '其他阻塞项' }),
    ).toHaveTextContent('其他阻塞');
  });

  it('renders a legacy status without an active phase safely', () => {
    const legacy = runStatus({
      current_phase: null,
      active_phases: [],
      phases: {},
      pending_decisions: [],
      last_event_at: null,
    });

    renderWithProviders(<RunStageView status={legacy} />);

    expect(screen.getByText('无活动阶段')).toBeInTheDocument();
    expect(screen.getByText('暂无待决策事项')).toBeInTheDocument();
    expect(screen.getAllByText('状态未知').length).toBeGreaterThan(0);
  });

  it('uses C-phases for change runs', () => {
    const change = runStatus({
      dag: 'change',
      current_phase: 'C2',
      active_phases: ['C2'],
      phases: {
        C1: { status: 'passed' },
        C2: { status: 'running' },
      },
      gates: {},
    });

    renderWithProviders(<RunStageView status={change} />);

    const timeline = screen.getByRole('list', { name: '阶段时间线' });
    expect(
      within(timeline).getByRole('listitem', { name: 'C1 通过' }),
    ).toBeInTheDocument();
    expect(
      within(timeline).getByRole('listitem', { name: 'C7 待定' }),
    ).toBeInTheDocument();
    expect(
      within(timeline).queryByRole('listitem', { name: /A1/ }),
    ).not.toBeInTheDocument();
  });
});
