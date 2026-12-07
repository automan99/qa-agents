import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { GuidePage } from './index';

const FIRST_DESIGN_PHASES = [
  { id: 'A1', name: 'requirement-analysis', agent: 'requirement-analyzer', dependsOn: [], gates: ['G1'] },
  { id: 'A2', name: 'experience-retrieval', agent: 'experience-retriever', dependsOn: ['A1'], gates: [] },
  { id: 'A3', name: 'test-strategy', agent: 'test-strategist', dependsOn: ['A1', 'A2'], gates: ['G2'] },
  { id: 'A4', name: 'test-modeling', agent: 'test-modeler', dependsOn: ['A3'], gates: [] },
  { id: 'A5', name: 'test-point-design', agent: 'test-point-designer', dependsOn: ['A4'], gates: ['G3'] },
  { id: 'A6', name: 'module-case-design', agent: 'module-case-designer', dependsOn: ['A5'], gates: [] },
  { id: 'A7', name: 'risk-exploration', agent: 'risk-explorer', dependsOn: ['A5'], gates: [] },
  { id: 'A8', name: 'independent-review', agent: 'independent-reviewer', dependsOn: ['A6', 'A7'], gates: ['G4'] },
  { id: 'A9', name: 'document-assembly', agent: 'document-assembler', dependsOn: ['A8'], gates: ['G5'] },
];

const CHANGE_PHASES = [
  { id: 'C1', name: 'document-diff', agent: 'tool-plane', dependsOn: [], gates: [] },
  { id: 'C2', name: 'semantic-change-analysis', agent: 'change-analyzer', dependsOn: ['C1'], gates: ['C-G1'] },
  { id: 'C3', name: 'impact-analysis', agent: 'tool-plane', dependsOn: ['C2'], gates: [] },
  { id: 'C4', name: 'affected-asset-planning', agent: 'tool-plane', dependsOn: ['C3'], gates: [] },
  { id: 'C5', name: 'incremental-design', agent: 'incremental-designer', dependsOn: ['C4'], gates: [] },
  { id: 'C6', name: 'regression-review', agent: 'regression-reviewer', dependsOn: ['C5'], gates: ['C-G4'] },
  { id: 'C7', name: 'baseline-publish', agent: 'tool-plane', dependsOn: ['C6'], gates: [] },
];

function capabilitiesFixture(): {
  pipelines: {
    id: string;
    description: string;
    phases: {
      id: string;
      name: string;
      agent: string;
      dependsOn: string[];
      gates: string[];
    }[];
  }[];
  skills: { id: string }[];
  methods: { id: string }[];
  agents: { id: string; name: string; role: string; skills: string[] }[];
  rulesSummary: {
    total: number;
    byScope: Record<string, number>;
    byType: Record<string, number>;
  };
} {
  return {
    pipelines: [
      {
        id: 'first-design',
        description: '全新测试设计 DAG。',
        phases: FIRST_DESIGN_PHASES,
      },
      {
        id: 'change',
        description: '增量变更与回归工作流。',
        phases: CHANGE_PHASES,
      },
    ],
    skills: [{ id: 'requirement-analysis' }],
    methods: [{ id: 'boundary-value' }, { id: 'scenario' }],
    agents: [
      {
        id: 'requirement-analyzer',
        name: '需求分析器（Requirement Analyzer）',
        role: 'specialist',
        skills: ['requirement-analysis'],
      },
    ],
    rulesSummary: { total: 12, byScope: { global: 12 }, byType: { process: 12 } },
  };
}

function useCapabilities(payload: ReturnType<typeof capabilitiesFixture>) {
  server.use(
    http.get('/api/capabilities', () => HttpResponse.json(payload)),
  );
}

describe('GuidePage', () => {
  it('renders both pipelines, phase nodes, gate badges, and summary links', async () => {
    useCapabilities(capabilitiesFixture());

    renderWithProviders(<GuidePage />);

    expect(
      await screen.findByRole('heading', { name: '全新测试设计' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /到可执行、可评审的测试资产/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/不生成、也不执行测试代码/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '变更设计' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('全新测试设计 DAG。'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('增量变更与回归工作流。'),
    ).toBeInTheDocument();

    const flows = screen.getAllByRole('list', { name: '阶段流程' });
    expect(flows).toHaveLength(2);
    const firstDesignFlow = flows[0];
    for (const id of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9']) {
      expect(within(firstDesignFlow).getByText(id)).toBeInTheDocument();
    }
    for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5']) {
      expect(within(firstDesignFlow).getByText(gate)).toBeInTheDocument();
    }
    expect(
      within(firstDesignFlow).getByText('requirement-analyzer'),
    ).toBeInTheDocument();

    expect(
      screen.getByText('拆分需求、抽取业务规则'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('无未解决歧义，来源可追溯'),
    ).toBeInTheDocument();

    const agentsLink = screen.getByRole('link', { name: /代理/ });
    expect(agentsLink).toHaveAttribute('href', '/agents');
    const skillsLink = screen.getByRole('link', { name: /技能/ });
    expect(skillsLink).toHaveAttribute('href', '/skills');
    const rulesLink = screen.getByRole('link', { name: /规则/ });
    expect(rulesLink).toHaveAttribute('href', '/rules');
  });

  it('renders an empty state when no pipelines are available', async () => {
    useCapabilities({
      pipelines: [],
      skills: [],
      methods: [],
      agents: [],
      rulesSummary: { total: 0, byScope: {}, byType: {} },
    });

    renderWithProviders(<GuidePage />);

    expect(await screen.findByText('暂无可用流水线')).toBeInTheDocument();
  });

  it('renders an error state with retry when the API fails', async () => {
    server.use(
      http.get('/api/capabilities', () =>
        HttpResponse.json(
          { error: 'internal_error', message: '能力接口不可用' },
          { status: 500 },
        ),
      ),
    );

    renderWithProviders(<GuidePage />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('能力接口不可用');
    expect(within(alert).getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
