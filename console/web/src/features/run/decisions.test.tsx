import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { RunStatus } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { DecisionsPanel } from './DecisionsPanel';

function status(overrides: Partial<RunStatus> = {}): RunStatus {
  return {
    run_id: 'RUN-1', project_id: 'P1', dag: 'first-design',
    state: 'running', current_phase: 'A1', active_phases: ['A1'],
    phases: {}, gates: {}, progress: {
      total_modules: 0, finished_modules: 0, running_modules: [],
    },
    pending_decisions: [],
    decisions: [
      {
        schema_version: '1.0',
        decision_id: 'DEC-1',
        run_id: 'RUN-1', project_id: 'P1', phase: 'A1', agent: null,
        kind: 'choose', question: '退款时限？', context: null,
        options: [
          { id: '7d', label: '7 天' },
          { id: '15d', label: '15 天' },
        ],
        allow_custom: false, blocking: true, dedupe_key: null,
        source_refs: [], status: 'open', answer: null,
        answered_via: null, answered_by: null,
        created_at: '2026-12-05T10:15:00Z', answered_at: null,
        expires_at: null, consumed_at: null,
      },
    ],
    last_event_at: null,
    ...overrides,
  };
}

describe('DecisionsPanel', () => {
  it('renders options and posts the selected answer', async () => {
    const posted: unknown[] = [];
    server.use(
      http.post(
        '/api/runs/P1/RUN-1/decisions/DEC-1/answer',
        async ({ request }) => {
          posted.push(await request.json());
          return HttpResponse.json({ ok: true, decision: {} });
        },
      ),
    );

    renderWithProviders(<DecisionsPanel status={status()} />);
    fireEvent.click(screen.getByLabelText('7 天'));
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));

    await waitFor(() => {
      expect(posted).toEqual([{ option_id: '7d' }]);
    });
  });

  it('shows the conflict message when answered elsewhere', async () => {
    server.use(
      http.post(
        '/api/runs/P1/RUN-1/decisions/DEC-1/answer',
        () =>
          HttpResponse.json(
            { error: 'already_answered', message: '已在另一处回答' },
            { status: 409 },
          ),
      ),
    );

    renderWithProviders(<DecisionsPanel status={status()} />);
    fireEvent.click(screen.getByLabelText('7 天'));
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '已在另一处回答',
    );
  });

  it('renders answered decisions and legacy blockers separately', () => {
    const base = status();
    base.decisions = [
      { ...base.decisions[0], status: 'answered',
        answer: { option_id: '7d', text: '7 天', custom: null },
        answered_via: 'cli', answered_at: '2026-12-05T10:16:00Z' },
    ];
    base.pending_decisions = [
      { source: 'conflict_ir', message: 'CF-003 仍未解决' },
    ];

    renderWithProviders(<DecisionsPanel status={base} />);
    expect(screen.getByText('7 天')).toBeInTheDocument();
    expect(screen.getByText('已在会话回答')).toBeInTheDocument();
    expect(
      screen.getByRole('list', { name: '其他阻塞项' }),
    ).toHaveTextContent('CF-003 仍未解决');
  });

  it('renders expired decisions and decision errors', () => {
    const base = status();
    base.decisions = [
      {
        ...base.decisions[0],
        status: 'expired',
        expires_at: '2000-01-01T00:00:00Z',
      },
    ];
    base.decision_errors = ['DEC-BAD.json: invalid JSON'];

    renderWithProviders(<DecisionsPanel status={base} />);

    expect(screen.getByText('已过期')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('DEC-BAD.json');
  });

  it('shows the session wake hint from the notified flag', async () => {
    server.use(
      http.post(
        '/api/runs/P1/RUN-1/decisions/DEC-1/answer',
        () =>
          HttpResponse.json({ ok: true, decision: {}, notified: false }),
      ),
    );

    renderWithProviders(<DecisionsPanel status={status()} />);
    fireEvent.click(screen.getByLabelText('7 天'));
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));

    expect(
      await screen.findByText(/回到会话输入『继续』/),
    ).toBeInTheDocument();
  });

  it('warns and disables submit when a decision has no way to answer', () => {
    const base = status();
    base.decisions = [
      {
        ...base.decisions[0],
        question: '补齐三个阈值',
        options: [],
        allow_custom: false,
      },
    ];

    renderWithProviders(<DecisionsPanel status={base} />);

    expect(screen.getByRole('alert')).toHaveTextContent('无法回答');
    expect(screen.getByRole('button', { name: '提交回答' })).toBeDisabled();
  });

  it('shows source refs on open decisions', () => {
    const base = status();
    base.decisions[0].source_refs = [
      { artifact: 'conflict-ir.json', ref: 'CF-003' },
    ];

    renderWithProviders(<DecisionsPanel status={base} />);

    expect(
      screen.getByText(/conflict-ir\.json#CF-003/),
    ).toBeInTheDocument();
  });
});
