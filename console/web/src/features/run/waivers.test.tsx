import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunWaiversView } from './RunWaiversView';

const view = {
  exists: true,
  requests: [
    {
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
          evidence_ref: null,
        },
      ],
      remediation_plan: {
        description: '后续补充',
        target_date: '2027-01-01',
      },
      approved_by: ['产品负责人'],
      expires_at: '2099-01-01',
      signed: true,
      raw: { waiver_id: 'WVR-1' },
    },
    {
      waiver_id: 'WVR-2',
      obligation_id: 'OBL-2',
      risk_level: 'CRITICAL',
      reason_code: 'other',
      rationale: '安全边界未定义',
      residual_risk: '存在越权风险',
      residual_risk_owner: '产品负责人',
      compensating_verification: [],
      remediation_plan: null,
      approved_by: ['产品负责人'],
      expires_at: '2020-01-01',
      signed: false,
      raw: { waiver_id: 'WVR-2' },
    },
  ],
  counts: { total: 2, signed: 1, pending: 1, byRisk: { HIGH: 1, CRITICAL: 1 } },
  ledger: {
    total: 4,
    covered: 1,
    notApplicableProposed: 3,
    notApplicable: 0,
    waived: 0,
    uncovered: 0,
    pending: 0,
    stale: 0,
  },
  reviewOnly: [
    {
      obligationId: 'OBL-3',
      riskLevel: 'MEDIUM',
      coverageItem: '审计留存',
      question: '缺少留存周期',
      rationale: '由独立评审确认',
    },
  ],
  checks: [
    {
      id: 'expired',
      tone: 'danger',
      message: '存在已过期的豁免，签署前需要刷新 expires_at',
      waiverIds: ['WVR-2'],
    },
    {
      id: 'critical_approvers',
      tone: 'danger',
      message: 'CRITICAL 豁免需要至少两名不同的批准人',
      waiverIds: ['WVR-2'],
    },
  ],
  signed: {
    exists: true,
    total: 1,
    waiverIds: ['WVR-1'],
    signedAt: '2026-12-06T10:00:00Z',
  },
  command: {
    cwd: '/product',
    runDir: '.atd/projects/P1/runs/RUN-1',
    cli: 'node /plugin/tools/atd/cli.js',
    lines: [
      'cd /product',
      'RUN=.atd/projects/P1/runs/RUN-1',
      'export ATD_LEDGER_KEY="<在独立终端输入或生成>"',
      'node /plugin/tools/atd/cli.js approve-waiver --run-dir "$RUN" --input "$RUN/waiver-requests.json" --json',
      'node /plugin/tools/atd/cli.js check-gate --gate G4 --run-dir "$RUN"',
    ],
    notes: ['密钥只在独立终端输入，控制台不接收、不保存、不回显。'],
    instructionsPath: '/product/.atd/projects/P1/runs/RUN-1/waiver-instructions.md',
  },
  linkEnabled: false,
  approval: {},
  warnings: [],
};

describe('RunWaiversView', () => {
  it('shows summary, checks, requests, review-only N/A, and a copyable command', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/waivers', () => HttpResponse.json(view)),
    );
    renderWithProviders(<RunWaiversView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('2 条请求')).toBeInTheDocument();
    expect(screen.getByText('待签 1')).toBeInTheDocument();
    expect(screen.getByText('已签 1')).toBeInTheDocument();
    expect(screen.getByText('HIGH 1')).toBeInTheDocument();
    expect(screen.getByText('CRITICAL 1')).toBeInTheDocument();
    expect(
      screen.getByText(/台账 4 条义务 · 已覆盖 1 · N\/A 提案 3 · 未覆盖 0/),
    ).toBeInTheDocument();

    expect(
      screen.getByText('存在已过期的豁免，签署前需要刷新 expires_at'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('CRITICAL 豁免需要至少两名不同的批准人'),
    ).toBeInTheDocument();

    expect(screen.getByText('来源未声明容量')).toBeInTheDocument();
    expect(screen.getByText('安全边界未定义')).toBeInTheDocument();
    expect(screen.getByText('OBL-3')).toBeInTheDocument();
    expect(screen.getByText('审计留存')).toBeInTheDocument();

    expect(
      screen.getByText(/approve-waiver/, { selector: 'pre' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/ATD_LEDGER_KEY="<在独立终端输入或生成>"/, {
        selector: 'pre',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/waiver-instructions\.md/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: /^查看/ })[0]);
    const drawer = screen.getByRole('dialog', { name: /WVR-1/ });
    expect(within(drawer).getByText('生产可能无上限')).toBeInTheDocument();
    expect(
      within(drawer).getByText(/"waiver_id": "WVR-1"/),
    ).toBeInTheDocument();
  });

  it('copies the signing command', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    server.use(
      http.get('/api/runs/P1/RUN-1/waivers', () => HttpResponse.json(view)),
    );
    renderWithProviders(<RunWaiversView projectId="P1" runId="RUN-1" />);

    fireEvent.click(
      await screen.findByRole('button', { name: '复制签署命令' }),
    );
    expect(writeText).toHaveBeenCalledWith(view.command.lines.join('\n'));
    expect(
      await screen.findByRole('button', { name: '已复制' }),
    ).toBeInTheDocument();
  });

  it('generates a waiver link and shows the approval status', async () => {
    server.use(
      http.post('/api/runs/P1/RUN-1/waivers/WVR-2/links', () =>
        HttpResponse.json({
          links: [
            {
              link_id: 'sha256:x',
              url: 'https://atd.example.com/waiver/tok',
              expires_at: '2026-12-09T00:00:00Z',
            },
          ],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/waivers', () =>
        HttpResponse.json({
          ...view,
          linkEnabled: true,
          approval: {
            'WVR-2': {
              status: 'none',
              approvals: [],
              requiredApprovers: 2,
              activeLinkCount: 0,
              lastError: null,
            },
          },
        }),
      ),
    );
    renderWithProviders(
      <RunWaiversView projectId="P1" runId="RUN-1" />,
    );
    const buttons = await screen.findAllByRole('button', {
      name: '生成审批链接',
    });
    fireEvent.click(buttons[0]);
    expect(
      await screen.findByDisplayValue(
        'https://atd.example.com/waiver/tok',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('待审批')).toBeInTheDocument();
  });

  it('shows an explicit empty state when no waiver files exist', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/waivers', () =>
        HttpResponse.json({
          ...view,
          exists: false,
          requests: [],
          counts: { total: 0, signed: 0, pending: 0, byRisk: {} },
          ledger: null,
          reviewOnly: [],
          checks: [],
          signed: { exists: false, total: 0, waiverIds: [], signedAt: null },
        }),
      ),
    );
    renderWithProviders(<RunWaiversView projectId="P1" runId="RUN-1" />);
    expect(await screen.findByText('暂无待签豁免')).toBeInTheDocument();
  });

  it('submits a self-declared approval with employee ids and names', async () => {
    let payload: unknown = null;
    server.use(
      http.get('/api/runs/P1/RUN-1/waivers', () =>
        HttpResponse.json(view),
      ),
      http.post(
        '/api/runs/P1/RUN-1/waivers/WVR-2/approve',
        async ({ request }) => {
          payload = await request.json();
          return HttpResponse.json({
            status: 'signed',
            waiver_id: 'WVR-2',
            coverage: { summary: {}, metrics: {}, gaps: [] },
            gate: {
              gate: 'G4',
              status: 'pass',
              blockers: [],
              warnings: [],
            },
          });
        },
      ),
    );
    renderWithProviders(
      <RunWaiversView projectId="P1" runId="RUN-1" />,
    );

    fireEvent.click(
      await screen.findByRole('button', {
        name: '录入审批 WVR-2',
      }),
    );
    fireEvent.change(screen.getByLabelText('工号 1'), {
      target: { value: 'E-001' },
    });
    fireEvent.change(screen.getByLabelText('姓名 1'), {
      target: { value: '李四' },
    });
    fireEvent.change(screen.getByLabelText('工号 2'), {
      target: { value: 'E-002' },
    });
    fireEvent.change(screen.getByLabelText('姓名 2'), {
      target: { value: '王五' },
    });
    fireEvent.click(screen.getByLabelText('已与相关人确认'));
    fireEvent.click(
      screen.getByRole('button', { name: '确认审批' }),
    );

    expect(await screen.findByText(/审批完成/)).toBeInTheDocument();
    expect(payload).toEqual({
      approvers: [
        { employee_id: 'E-001', name: '李四' },
        { employee_id: 'E-002', name: '王五' },
      ],
    });
  });
});
