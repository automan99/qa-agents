import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { RunEvent } from '../../api/types';
import { openEventStream } from '../../api/sse';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunLogsView } from './RunLogsView';

vi.mock('../../api/sse', () => ({ openEventStream: vi.fn() }));

const closeStream = vi.fn();
let emit: ((event: RunEvent) => void) | null = null;

beforeEach(() => {
  emit = null;
  closeStream.mockClear();
  vi.mocked(openEventStream).mockReset();
  vi.mocked(openEventStream).mockImplementation(
    (_projectId, _runId, onEvent) => {
      emit = onEvent;
      return { close: closeStream } as unknown as EventSource;
    },
  );
});

const STATIC_LOG: RunEvent = {
  timestamp: '2026-12-04T10:00:00Z',
  event: 'phase_started',
  phase: 'A5',
  message: '阶段 A5 开始',
};

const LIVE_EVENT: RunEvent = {
  timestamp: '2026-12-04T10:02:00Z',
  event: 'module_started',
  phase: 'A6',
  module: 'M-1',
  message: '模块 M-1 开始',
};

function renderLogs() {
  return renderWithProviders(
    <RunLogsView projectId="P1" runId="RUN-1" />,
    { route: '/runs/P1/RUN-1/logs' },
  );
}

describe('RunLogsView', () => {
  it('renders static log events with readable labels', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/logs', () =>
        HttpResponse.json({ events: [STATIC_LOG] }),
      ),
    );

    renderLogs();

    expect(await screen.findByText('阶段 A5 开始')).toBeInTheDocument();
    expect(screen.getByText('阶段开始')).toBeInTheDocument();
    expect(screen.getByText('A5')).toBeInTheDocument();
  });

  it('prepends live events and ignores duplicates', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/logs', () =>
        HttpResponse.json({ events: [STATIC_LOG] }),
      ),
    );

    renderLogs();

    expect(await screen.findByText('阶段 A5 开始')).toBeInTheDocument();

    act(() => {
      emit?.(LIVE_EVENT);
      emit?.({ ...LIVE_EVENT });
      emit?.({ ...STATIC_LOG });
    });

    expect(screen.getAllByText('模块 M-1 开始')).toHaveLength(1);
    expect(screen.getAllByText('阶段 A5 开始')).toHaveLength(1);
    expect(screen.getByText('模块开始')).toBeInTheDocument();
  });

  it('closes the live stream on unmount', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/logs', () =>
        HttpResponse.json({ events: [] }),
      ),
    );

    const view = renderLogs();
    await screen.findByText('暂无日志');

    view.unmount();

    expect(closeStream).toHaveBeenCalled();
  });

  it('renders an empty state when there are no events', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/logs', () =>
        HttpResponse.json({ events: [] }),
      ),
    );

    renderLogs();

    expect(await screen.findByText('暂无日志')).toBeInTheDocument();
  });

  it('renders the server message when logs fail to load', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/logs', () =>
        HttpResponse.json(
          { error: 'logs_unavailable', message: '日志不可用' },
          { status: 500 },
        ),
      ),
    );

    renderLogs();

    expect(await screen.findByRole('alert')).toHaveTextContent('日志不可用');
  });

  it('labels resolved decisions', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/logs', () =>
        HttpResponse.json({
          events: [
            {
              timestamp: '2026-12-04T10:03:00Z',
              event: 'decision_resolved',
              phase: 'A5',
              decision_id: 'DEC-1',
              message: '已回答',
            },
          ],
        }),
      ),
    );

    renderLogs();

    expect(await screen.findByText('已决策')).toBeInTheDocument();
  });
});
