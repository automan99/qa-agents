import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { RunReportSummary, RunStatus } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunReportView } from './RunReportView';

const STATUS: RunStatus = {
  run_id: 'RUN-1',
  project_id: 'P1',
  dag: 'first-design',
  state: 'running',
  current_phase: 'A9',
  active_phases: ['A9'],
  phases: {},
  gates: { G5: 'pass', 'E-G5': 'pass' },
  progress: {
    total_modules: 1,
    finished_modules: 1,
    running_modules: [],
  },
  pending_decisions: [],
  decisions: [],
  last_event_at: '2026-12-07T04:00:00Z',
};

const DESIGN: RunReportSummary = {
  kind: 'design',
  title: '测试设计报告',
  filename: 'test-design-report.md',
  available: true,
  generatedAt: '2026-12-07T02:00:00Z',
  gateId: 'G5',
};

const AUTOMATION: RunReportSummary = {
  kind: 'automation',
  title: '自动化测试报告',
  filename: 'automation-report.md',
  available: true,
  generatedAt: '2026-12-07T03:00:00Z',
  gateId: 'E-G5',
};

const DESIGN_MARKDOWN = '# 测试设计报告\n\n内容';
const AUTOMATION_MARKDOWN = '# 自动化测试报告\n\n自动化内容';

function mockReports(
  items: RunReportSummary[],
  details: {
    design?: Partial<RunReportSummary> & { markdown: string | null };
    automation?: Partial<RunReportSummary> & { markdown: string | null };
  },
) {
  server.use(
    http.get('/api/runs/P1/RUN-1/reports', () =>
      HttpResponse.json({ items }),
    ),
    http.get('/api/runs/P1/RUN-1/reports/design', () => {
      const detail = details.design ?? { ...DESIGN, markdown: null };
      return HttpResponse.json({ ...DESIGN, ...detail });
    }),
    http.get('/api/runs/P1/RUN-1/reports/automation', () => {
      const detail = details.automation ?? { ...AUTOMATION, markdown: null };
      return HttpResponse.json({ ...AUTOMATION, ...detail });
    }),
  );
}

function renderView(status: RunStatus = STATUS) {
  return renderWithProviders(
    <RunReportView projectId="P1" runId="RUN-1" status={status} />,
  );
}

describe('RunReportView', () => {
  it('renders a single available report without a switch control', async () => {
    mockReports([DESIGN], {
      design: { markdown: DESIGN_MARKDOWN },
    });

    renderView();

    expect(await screen.findByText('内容')).toBeInTheDocument();
    expect(screen.getByText('test-design-report.md')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '自动化测试报告' }),
    ).not.toBeInTheDocument();
  });

  it('switches between design and automation reports', async () => {
    mockReports([DESIGN, AUTOMATION], {
      design: { markdown: DESIGN_MARKDOWN },
      automation: { markdown: AUTOMATION_MARKDOWN },
    });

    renderView();

    expect(await screen.findByText('内容')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '测试设计报告' }),
    ).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '自动化测试报告' }));

    expect(await screen.findByText('自动化内容')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '自动化测试报告' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('automation-report.md')).toBeInTheDocument();
  });

  it('shows an empty state with the expected filename when no report exists', async () => {
    mockReports(
      [
        { ...DESIGN, available: false, generatedAt: null },
        { ...AUTOMATION, available: false, generatedAt: null },
      ],
      {
        design: {
          available: false,
          generatedAt: null,
          markdown: null,
        },
        automation: {
          available: false,
          generatedAt: null,
          markdown: null,
        },
      },
    );

    renderView();

    expect(await screen.findByText('报告尚未生成')).toBeInTheDocument();
    expect(
      screen.getByText('预期文件：test-design-report.md'),
    ).toBeInTheDocument();
  });

  it('shows a delivery warning when the active report gate did not pass', async () => {
    const failedStatus: RunStatus = {
      ...STATUS,
      gates: { G5: 'pass', 'E-G5': 'fail' },
    };
    mockReports([AUTOMATION], {
      automation: { markdown: AUTOMATION_MARKDOWN },
    });

    renderView(failedStatus);

    expect(
      await screen.findByText('最终门禁未通过，报告不可作为交付'),
    ).toBeInTheDocument();
  });

  it('shows the raw markdown when the source view is selected', async () => {
    mockReports([DESIGN], {
      design: { markdown: DESIGN_MARKDOWN },
    });

    renderView();

    expect(await screen.findByText('内容')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '源文件' }));

    expect(await screen.findByText(/# 测试设计报告/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '源文件' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });
});
