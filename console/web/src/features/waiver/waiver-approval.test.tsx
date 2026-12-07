import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { AppRoutes } from '../../app/routes';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';

function linkView() {
  return {
    link: {
      link_id: 'sha256:x',
      waiver_id: 'WVR-1',
      expires_at: '2026-12-09T00:00:00Z',
      status: 'active',
    },
    waiver: {
      waiver_id: 'WVR-1',
      obligation_id: 'OBL-1',
      risk_level: 'HIGH',
      reason_code: 'other',
      rationale: '来源未声明容量',
      residual_risk: '生产可能无上限',
      residual_risk_owner: '业务负责人',
      compensating_verification: [
        {
          type: 'manual_verification',
          description: '需求评审确认',
          schedule: '上线前',
        },
      ],
      remediation_plan: {
        description: '后续补充',
        target_date: '2027-01-01',
      },
      expires_at: '2099-01-01',
    },
    approvals: [],
    requiredApprovers: 1,
    canApprove: true,
    status: 'active',
  };
}

function renderAt(path: string) {
  renderWithProviders(<AppRoutes />, { route: path });
}

describe('WaiverApprovalPage', () => {
  it('shows the waiver and approves it', async () => {
    let gets = 0;
    server.use(
      http.get('/api/waiver-links/tok', () => {
        gets += 1;
        return gets === 1
          ? HttpResponse.json(linkView())
          : HttpResponse.json(
              { error: 'link_used', message: '链接已使用' },
              { status: 410 },
            );
      }),
      http.post('/api/waiver-links/tok/approve', () =>
        HttpResponse.json({
          status: 'signed',
          waiver_id: 'WVR-1',
          gate: { status: 'pass', blockers: [] },
        }),
      ),
    );
    renderAt('/waiver/tok');
    expect(await screen.findByText(/WVR-1/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: '确认豁免' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: '确认提交' }),
    );
    expect(await screen.findByText('豁免已签署')).toBeInTheDocument();
  });

  it('shows 410 for an expired link', async () => {
    server.use(
      http.get('/api/waiver-links/tok', () =>
        HttpResponse.json(
          { error: 'link_expired', message: '链接已过期' },
          { status: 410 },
        ),
      ),
    );
    renderAt('/waiver/tok');
    expect(await screen.findByText('链接已过期')).toBeInTheDocument();
  });
});
