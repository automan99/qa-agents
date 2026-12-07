import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunGatesView } from './RunGatesView';

describe('RunGatesView', () => {
  it('shows summary, blockers, and coverage obligations', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({
          items: [
            {
              id: 'G1',
              status: 'pass',
              checked_at: null,
              blockers: [],
              warnings: [],
            },
            {
              id: 'G3',
              status: 'fail',
              checked_at: '2026-12-06T01:00:00Z',
              blockers: ['缺少义务 OBL-1'],
              warnings: ['提醒项'],
            },
          ],
          coverage: {
            counts: {
              covered: 1,
              waived: 0,
              notApplicable: 0,
              uncovered: 1,
              pending: 0,
              stale: 0,
            },
            items: [
              {
                id: 'OBL-1',
                coverageItem: '退款金额边界',
                riskLevel: 'HIGH',
                status: 'uncovered',
                testPointIds: [],
                testCaseIds: [],
              },
              {
                id: 'OBL-2',
                coverageItem: '重复退款',
                riskLevel: 'LOW',
                status: 'covered',
                testPointIds: ['TP-1'],
                testCaseIds: ['TC-1'],
              },
            ],
          },
          warnings: [],
        }),
      ),
    );
    renderWithProviders(<RunGatesView projectId="P1" runId="RUN-1" />);
    expect(await screen.findByText('1 通过')).toBeInTheDocument();
    expect(screen.getByText('1 未通过')).toBeInTheDocument();
    expect(screen.getByText('缺少义务 OBL-1')).toBeInTheDocument();
    expect(screen.getByText('提醒项')).toBeInTheDocument();
    expect(screen.getByText('退款金额边界')).toBeInTheDocument();
    expect(screen.getByText(/阻塞 1 项/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /G3/ }));
    expect(screen.queryByText('缺少义务 OBL-1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /G3/ }));
    expect(screen.getByText('缺少义务 OBL-1')).toBeInTheDocument();
  });

  it('links a failed G4 to the waiver view', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({
          items: [
            {
              id: 'G4',
              status: 'fail',
              checked_at: null,
              blockers: ['缺少豁免签名'],
              warnings: [],
            },
          ],
          coverage: null,
          warnings: [],
        }),
      ),
    );
    renderWithProviders(<RunGatesView projectId="P1" runId="RUN-1" />);
    const link = await screen.findByRole('link', { name: '去核对豁免' });
    expect(link).toHaveAttribute('href', '/runs/P1/RUN-1/waivers');
  });

  it('shows an explicit empty state when there are no gates', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({ items: [], coverage: null, warnings: [] }),
      ),
    );
    renderWithProviders(<RunGatesView projectId="P1" runId="RUN-1" />);
    expect(await screen.findByText('暂无门禁信息')).toBeInTheDocument();
  });

  it('keeps gate warnings visible when there are no gate rows', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({
          items: [],
          coverage: null,
          warnings: ['G3.json: Unexpected end of JSON input'],
        }),
      ),
    );
    renderWithProviders(<RunGatesView projectId="P1" runId="RUN-1" />);
    expect(
      await screen.findByText(/G3\.json: Unexpected end of JSON input/),
    ).toBeInTheDocument();
    expect(screen.queryByText('暂无门禁信息')).not.toBeInTheDocument();
  });
});
