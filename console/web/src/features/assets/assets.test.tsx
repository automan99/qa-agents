import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import {
  AgentsCatalogPage,
  ArtifactLibraryPage,
  SkillsCatalogPage,
} from './index';

const AGENTS = [
  {
    id: 'requirement-analyzer',
    name: '需求分析器（Requirement Analyzer）',
    role: 'specialist',
    skills: ['requirement-analysis', 'test-point-design'],
  },
  {
    id: 'module-case-designer',
    name: '模块用例设计器（Module Case Designer）',
    role: 'specialist',
    skills: ['test-case-standard'],
  },
];

const SKILLS = [
  {
    id: 'requirement-analysis',
    category: 'requirement',
    status: 'active',
    applicable_phases: ['A1'],
    description: '原子化拆分需求与业务规则。',
    depends_on_methods: [],
  },
  {
    id: 'test-point-design',
    category: 'test_design',
    status: 'active',
    applicable_phases: ['A5', 'A6'],
    description: '跨覆盖维度推导可溯源测试点。',
    depends_on_methods: ['boundary-value', 'scenario'],
  },
];

const METHODS = [
  { id: 'boundary-value' },
  { id: 'scenario' },
  { id: 'decision-table' },
];

function capabilitiesFixture(overrides: Record<string, unknown> = {}) {
  return {
    pipelines: [],
    skills: SKILLS,
    methods: METHODS,
    agents: AGENTS,
    rulesSummary: { total: 0, byScope: {}, byType: {} },
    ...overrides,
  };
}

describe('AgentsCatalogPage', () => {
  it('lists agents with id, name, role, and skills', async () => {
    server.use(
      http.get('/api/capabilities', () =>
        HttpResponse.json(capabilitiesFixture()),
      ),
    );

    renderWithProviders(<AgentsCatalogPage />);

    expect(
      await screen.findByText('需求分析器（Requirement Analyzer）'),
    ).toBeInTheDocument();
    expect(screen.getByText('requirement-analyzer')).toBeInTheDocument();
    expect(screen.getAllByText('specialist')).toHaveLength(2);
    expect(screen.getByText('requirement-analysis')).toBeInTheDocument();
    expect(
      screen.getByText('模块用例设计器（Module Case Designer）'),
    ).toBeInTheDocument();
  });

  it('renders an empty state when there are no agents', async () => {
    server.use(
      http.get('/api/capabilities', () =>
        HttpResponse.json(capabilitiesFixture({ agents: [] })),
      ),
    );

    renderWithProviders(<AgentsCatalogPage />);

    expect(await screen.findByText('暂无代理')).toBeInTheDocument();
  });
});

describe('SkillsCatalogPage', () => {
  it('lists skills with category, phases, description, and method counts', async () => {
    server.use(
      http.get('/api/capabilities', () =>
        HttpResponse.json(capabilitiesFixture()),
      ),
    );

    renderWithProviders(<SkillsCatalogPage />);

    expect(
      await screen.findByText('共 2 个技能，已收录 3 种设计方法'),
    ).toBeInTheDocument();
    const row = screen.getByText('test-point-design').closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('test_design')).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('A5、A6')).toBeInTheDocument();
    expect(
      within(row as HTMLElement).getByText('跨覆盖维度推导可溯源测试点。'),
    ).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('2')).toBeInTheDocument();
  });

  it('renders an empty state when there are no skills', async () => {
    server.use(
      http.get('/api/capabilities', () =>
        HttpResponse.json(capabilitiesFixture({ skills: [] })),
      ),
    );

    renderWithProviders(<SkillsCatalogPage />);

    expect(await screen.findByText('暂无技能')).toBeInTheDocument();
  });
});

describe('ArtifactLibraryPage', () => {
  it('lists runs and navigates to the selected run artifacts route', async () => {
    server.use(
      http.get('/api/runs', () =>
        HttpResponse.json({
          items: [
            {
              projectId: 'P1',
              runId: 'RUN-1',
              dag: 'first-design',
              state: 'running',
              currentPhase: 'A5',
              updatedAt: '2026-12-05T08:00:00Z',
            },
            {
              projectId: 'P2',
              runId: 'RUN-2',
              dag: 'change',
              state: 'completed',
              currentPhase: null,
              updatedAt: '2026-12-04T08:00:00Z',
            },
          ],
        }),
      ),
    );

    renderWithProviders(
      <Routes>
        <Route path="/artifacts" element={<ArtifactLibraryPage />} />
        <Route
          path="/runs/:projectId/:runId/artifacts"
          element={<p>运行产物面板</p>}
        />
      </Routes>,
      { route: '/artifacts' },
    );

    expect(await screen.findByText('RUN-1')).toBeInTheDocument();
    expect(screen.getByText('RUN-2')).toBeInTheDocument();
    expect(screen.getByText('A5')).toBeInTheDocument();

    const link = screen.getByRole('link', { name: '查看 RUN-1 的产物' });
    expect(link).toHaveAttribute('href', '/runs/P1/RUN-1/artifacts');

    fireEvent.click(link);
    expect(await screen.findByText('运行产物面板')).toBeInTheDocument();
  });

  it('renders an empty state when there are no runs', async () => {
    server.use(
      http.get('/api/runs', () => HttpResponse.json({ items: [] })),
    );

    renderWithProviders(<ArtifactLibraryPage />);

    expect(await screen.findByText('暂无运行记录')).toBeInTheDocument();
  });

  it('renders an error state when runs fail to load', async () => {
    server.use(
      http.get('/api/runs', () =>
        HttpResponse.json(
          { error: 'internal_error', message: '运行列表不可用' },
          { status: 500 },
        ),
      ),
    );

    renderWithProviders(<ArtifactLibraryPage />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('运行列表不可用');
  });
});
