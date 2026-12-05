import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import type { RunEvent, RunStatus } from '../../api/types';
import { openEventStream } from '../../api/sse';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunDetailPage } from './RunDetailPage';

vi.mock('../../api/sse', () => ({ openEventStream: vi.fn() }));

let emitters: ((event: RunEvent) => void)[] = [];

beforeEach(() => {
  emitters = [];
  vi.mocked(openEventStream).mockReset();
  vi.mocked(openEventStream).mockImplementation(
    (_projectId, _runId, onEvent) => {
      emitters.push(onEvent);
      return { close: vi.fn() } as unknown as EventSource;
    },
  );
});

function status(answered: boolean): RunStatus & { runDir: string } {
  return {
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    state: 'running',
    current_phase: 'A1',
    active_phases: ['A1'],
    phases: { A1: { status: 'running' } },
    gates: {},
    progress: { total_modules: 0, finished_modules: 0, running_modules: [] },
    pending_decisions: [],
    decisions: [
      {
        schema_version: '1.0',
        decision_id: 'DEC-1',
        run_id: 'RUN-1',
        project_id: 'P1',
        phase: 'A1',
        agent: null,
        kind: 'choose',
        question: '退款时限？',
        context: null,
        options: [
          { id: '7d', label: '7 天' },
          { id: '15d', label: '15 天' },
        ],
        allow_custom: false,
        blocking: true,
        dedupe_key: null,
        source_refs: [],
        status: answered ? 'answered' : 'open',
        answer: answered
          ? { option_id: '7d', text: '7 天', custom: null }
          : null,
        answered_via: answered ? 'cli' : null,
        answered_by: answered ? 'local:session' : null,
        created_at: '2026-12-05T10:15:00Z',
        answered_at: answered ? '2026-12-05T10:16:00Z' : null,
        expires_at: null,
        consumed_at: null,
      },
    ],
    decision_errors: [],
    last_event_at: '2026-12-05T10:15:00Z',
    runDir: '/tmp/run-1',
  };
}

describe('decision event refresh', () => {
  it('refetches the run when a decision is resolved elsewhere', async () => {
    let calls = 0;
    server.use(
      http.get('/api/runs/P1/RUN-1', () => {
        calls += 1;
        return HttpResponse.json(status(calls > 1));
      }),
    );

    renderWithProviders(
      <Routes>
        <Route
          path="/runs/:projectId/:runId/*"
          element={<RunDetailPage />}
        />
      </Routes>,
      { route: '/runs/P1/RUN-1/stage' },
    );

    expect(await screen.findByText('退款时限？')).toBeInTheDocument();

    act(() => {
      for (const emitEvent of emitters) {
        emitEvent({
          timestamp: '2026-12-05T10:16:00Z',
          event: 'decision_resolved',
          phase: 'A1',
          decision_id: 'DEC-1',
          message: '已回答',
        });
      }
    });

    expect(await screen.findByText('已在会话回答')).toBeInTheDocument();
    expect(calls).toBeGreaterThan(1);
  });
});
