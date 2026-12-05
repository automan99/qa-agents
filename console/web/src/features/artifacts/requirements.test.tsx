import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ArtifactsPanel } from './index';

const RUN = '/api/runs/P1/RUN-1';

const ARTIFACTS = [
  {
    key: 'requirement-ir.json',
    file: 'requirement-ir.json',
    artifactType: 'requirement_ir',
    size: 120,
    modifiedAt: '2026-12-04T00:00:00.000Z',
  },
  {
    key: 'strategy-ir.json',
    file: 'strategy-ir.json',
    artifactType: 'strategy_ir',
    size: 80,
    modifiedAt: '2026-12-04T00:00:00.000Z',
  },
  {
    key: 'test-point-ir.json',
    file: 'test-point-ir.json',
    artifactType: 'test_point_ir',
    size: 60,
    modifiedAt: '2026-12-04T00:00:00.000Z',
  },
  {
    key: 'test-case-ir.json',
    file: 'test-case-ir.json',
    artifactType: 'test_case_ir',
    size: 60,
    modifiedAt: '2026-12-04T00:00:00.000Z',
  },
];

const REQUIREMENTS = {
  kind: 'requirements',
  items: [
    {
      id: 'R-01',
      title: '登录校验',
      description: '校验用户名与密码',
      type: 'functional',
      priority: 'P0',
      status: 'active',
      trustLevel: 'high',
      confidence: 0.9,
      sourceRefs: [],
      ambiguities: [],
      coveredTestPointIds: ['TP-1', 'TP-2'],
      uncovered: false,
    },
    {
      id: 'R-02',
      title: '遗留需求',
      description: '旧格式缺少覆盖信息',
      type: 'functional',
      status: '',
      trustLevel: '',
      confidence: 0,
      sourceRefs: [],
      ambiguities: [],
      uncovered: true,
    },
  ],
};

const STRATEGY = {
  kind: 'strategy',
  strategy: {
    strategyId: 'S-1',
    riskLevel: 'HIGH',
    objectives: ['确保核心流程'],
    scope: {},
    testDimensions: ['功能', '异常'],
    methods: [
      { name: '边界值', rationale: '覆盖边界', risksCovered: ['风险-1'] },
    ],
    coverageTargets: {},
    keyScenarios: ['并发下单'],
    inapplicableMethods: [],
    pendingItems: [],
  },
};

function installArtifactList() {
  server.use(http.get(`${RUN}/artifacts`, () => HttpResponse.json({ items: ARTIFACTS })));
}

describe('ArtifactsPanel requirements view', () => {
  it('renders the type rail and requirements with legacy fallbacks', async () => {
    installArtifactList();
    server.use(
      http.get(`${RUN}/views/requirements`, () =>
        HttpResponse.json(REQUIREMENTS),
      ),
    );

    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('登录校验')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '需求' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '策略' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '测试点' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '测试用例' })).toBeInTheDocument();

    expect(screen.getByText('P0')).toBeInTheDocument();
    expect(screen.getByText('TP-1')).toBeInTheDocument();
    expect(screen.getByText('TP-2')).toBeInTheDocument();
    expect(screen.getByText('未覆盖')).toBeInTheDocument();

    // Legacy requirement without priority / coverage fields falls back to `—`.
    const legacy = screen.getByText('遗留需求').closest('li');
    expect(legacy).not.toBeNull();
    expect(legacy as HTMLElement).toHaveTextContent('—');
  });

  it('renders the strategy view with objectives, methods, and risk', async () => {
    installArtifactList();
    server.use(
      http.get(`${RUN}/views/strategy`, () => HttpResponse.json(STRATEGY)),
    );

    renderWithProviders(
      <ArtifactsPanel projectId="P1" runId="RUN-1" initialType="strategy" />,
    );

    expect(await screen.findByText('确保核心流程')).toBeInTheDocument();
    expect(screen.getByText('边界值')).toBeInTheDocument();
    expect(screen.getByText('覆盖边界')).toBeInTheDocument();
    expect(screen.getByText('高风险')).toBeInTheDocument();
    expect(screen.getByText('并发下单')).toBeInTheDocument();
  });

  it('fetches the raw artifact when switching to JSON mode', async () => {
    installArtifactList();
    server.use(
      http.get(`${RUN}/views/requirements`, () =>
        HttpResponse.json(REQUIREMENTS),
      ),
      http.get(`${RUN}/artifacts/requirement-ir.json`, () =>
        HttpResponse.json({
          key: 'requirement-ir.json',
          artifactType: 'requirement_ir',
          data: {
            artifact_type: 'requirement_ir',
            rawMarker: 'raw-requirements-fixture',
            requirements: [],
          },
        }),
      ),
    );

    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);
    await screen.findByText('登录校验');

    fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));

    expect(
      await screen.findByText(/raw-requirements-fixture/),
    ).toBeInTheDocument();
  });

  it('shows the server message when the view artifact is missing', async () => {
    installArtifactList();
    server.use(
      http.get(`${RUN}/views/requirements`, () =>
        HttpResponse.json(
          {
            error: 'artifact_not_found',
            message: 'missing artifact: requirement-ir.json',
          },
          { status: 404 },
        ),
      ),
    );

    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);

    expect(
      await screen.findByText('missing artifact: requirement-ir.json'),
    ).toBeInTheDocument();
  });

  it('shows an error when the artifact list cannot be loaded', async () => {
    server.use(
      http.get(`${RUN}/artifacts`, () =>
        HttpResponse.json(
          { error: 'run_not_found', message: 'run not found: P1/RUN-1' },
          { status: 404 },
        ),
      ),
    );

    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);

    expect(
      await screen.findByText('run not found: P1/RUN-1'),
    ).toBeInTheDocument();
  });

  it('shows an empty state when the run has no artifacts', async () => {
    server.use(
      http.get(`${RUN}/artifacts`, () => HttpResponse.json({ items: [] })),
    );

    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('暂无产物')).toBeInTheDocument();
  });
});
