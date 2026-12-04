import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { AgentView } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunAgentsView } from './RunAgentsView';

function agent(phase: string, overrides: Partial<AgentView> = {}): AgentView {
  return {
    phase,
    agentId: `agent-${phase.toLowerCase()}`,
    name: `${phase} 测试代理`,
    role: '负责本阶段的测试设计',
    status: 'pending',
    skills: [],
    ruleScopes: [],
    outputs: [],
    ...overrides,
  };
}

const AGENTS: AgentView[] = [
  agent('A1', { status: 'passed', outputs: ['requirements.json'] }),
  agent('A2', { status: 'passed' }),
  agent('A3', { status: 'passed' }),
  agent('A4', { status: 'passed' }),
  agent('A5', { status: 'passed' }),
  agent('A6', {
    status: 'running',
    currentTask: '处理模块 M-1',
    module: 'M-1',
    modulesTotal: 2,
    modulesFinished: 1,
    skills: ['test-point-design', 'test-modeling'],
    ruleScopes: ['project', 'user'],
    outputs: ['test-points.yaml'],
  }),
  agent('A7', { status: 'pending' }),
  agent('A8', { status: 'pending' }),
  agent('A9', { status: 'pending' }),
];

function renderAgents() {
  return renderWithProviders(
    <RunAgentsView projectId="P1" runId="RUN-1" />,
    { route: '/runs/P1/RUN-1/agents' },
  );
}

describe('RunAgentsView', () => {
  it('renders a card for every agent with phase, status, and module progress', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/agents', () =>
        HttpResponse.json({ items: AGENTS }),
      ),
    );

    renderAgents();

    const cards = await screen.findAllByRole('button', { name: /^A\d/ });
    expect(cards).toHaveLength(9);

    const a6 = screen.getByRole('button', { name: 'A6 A6 测试代理' });
    expect(within(a6).getByText('进行中')).toBeInTheDocument();
    expect(within(a6).getByText('处理模块 M-1')).toBeInTheDocument();
    expect(within(a6).getByText('1/2')).toBeInTheDocument();
    expect(within(a6).getByText('test-point-design')).toBeInTheDocument();
    expect(within(a6).getByText('project')).toBeInTheDocument();
  });

  it('opens a drawer with skills, rule scopes, and outputs', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/agents', () =>
        HttpResponse.json({ items: AGENTS }),
      ),
    );

    renderAgents();

    fireEvent.click(
      await screen.findByRole('button', { name: 'A6 A6 测试代理' }),
    );

    const dialog = await screen.findByRole('dialog', {
      name: 'A6 A6 测试代理',
    });
    const drawer = within(dialog);
    expect(drawer.getByText('技能')).toBeInTheDocument();
    expect(drawer.getByText('test-point-design')).toBeInTheDocument();
    expect(drawer.getByText('test-modeling')).toBeInTheDocument();
    expect(drawer.getByText('规则作用域')).toBeInTheDocument();
    expect(drawer.getByText('project')).toBeInTheDocument();
    expect(drawer.getByText('user')).toBeInTheDocument();
    expect(drawer.getByText('产出')).toBeInTheDocument();
    expect(drawer.getByText('test-points.yaml')).toBeInTheDocument();
  });

  it('renders an empty state for a run without agents', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/agents', () =>
        HttpResponse.json({ items: [] }),
      ),
    );

    renderAgents();

    expect(await screen.findByText('暂无代理')).toBeInTheDocument();
  });

  it('renders the server message when agents fail to load', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/agents', () =>
        HttpResponse.json(
          { error: 'agents_unavailable', message: '代理状态不可用' },
          { status: 500 },
        ),
      ),
    );

    renderAgents();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '代理状态不可用',
    );
  });

  it('renders legacy agents that are missing optional fields', async () => {
    const legacy = {
      phase: 'A6',
      agentId: 'legacy-agent',
      name: '旧版代理',
      role: '历史数据',
      status: 'running',
    } as unknown as AgentView;

    server.use(
      http.get('/api/runs/P1/RUN-1/agents', () =>
        HttpResponse.json({ items: [legacy] }),
      ),
    );

    renderAgents();

    const card = await screen.findByRole('button', {
      name: 'A6 旧版代理',
    });
    expect(within(card).getByText('状态未知')).toBeInTheDocument();
    expect(within(card).getByText('进行中')).toBeInTheDocument();
  });
});
