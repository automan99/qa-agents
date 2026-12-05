import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { TreeView } from './TreeView';
import { TestPointsView } from './TestPointsView';

const RUN = '/api/runs/P1/RUN-1';

const TREE = {
  kind: 'tree',
  type: 'test_points',
  roots: [
    {
      id: 'feature:订单',
      kind: 'feature',
      label: '订单',
      count: 3,
      riskLevel: 'HIGH',
      children: [
        {
          id: 'layer:订单/系统',
          kind: 'layer',
          label: '系统',
          count: 2,
          riskLevel: 'HIGH',
          children: [
            {
              id: 'sub:订单/系统/超时取消',
              kind: 'sub_feature',
              label: '超时取消',
              count: 2,
              riskLevel: 'HIGH',
              children: [
                {
                  id: 'req:订单/系统/超时取消/REQ-1',
                  kind: 'requirement',
                  label: 'REQ-1 超时取消',
                  count: 2,
                  riskLevel: 'HIGH',
                  children: [],
                  leaves: [
                    {
                      id: 'TP-1',
                      title: '超时取消提示',
                      priority: 'P0',
                      riskLevel: 'HIGH',
                    },
                    {
                      id: 'TP-2',
                      title: '超时取消重试',
                      priority: 'P1',
                      riskLevel: 'MEDIUM',
                    },
                  ],
                },
              ],
              leaves: [],
            },
          ],
          leaves: [],
        },
        {
          id: 'layer:订单/UI',
          kind: 'layer',
          label: 'UI',
          count: 1,
          riskLevel: 'LOW',
          children: [
            {
              id: 'req:订单/UI/REQ-2',
              kind: 'requirement',
              label: 'REQ-2 直接挂层',
              count: 1,
              riskLevel: 'LOW',
              children: [],
              leaves: [
                {
                  id: 'TP-3',
                  title: '直接挂层测试点',
                  priority: 'P2',
                  riskLevel: 'LOW',
                },
              ],
            },
          ],
          leaves: [],
        },
      ],
      leaves: [],
    },
  ],
};

const TEST_POINTS = {
  kind: 'test_points',
  items: [
    {
      id: 'TP-1',
      title: '超时取消提示',
      module: '订单',
      category: 'functional',
      priority: 'P0',
      riskLevel: 'HIGH',
      status: 'draft',
      requirementIds: ['REQ-1'],
      ruleIds: [],
      designMethods: [],
      coverageDimensions: [],
      interfaceRefs: [],
      expectedSummary: '提示已取消',
      sourceRefs: [],
    },
    {
      id: 'TP-2',
      title: '超时取消重试',
      module: '订单',
      category: 'functional',
      priority: 'P1',
      riskLevel: 'MEDIUM',
      status: 'draft',
      requirementIds: ['REQ-1'],
      ruleIds: [],
      designMethods: [],
      coverageDimensions: [],
      interfaceRefs: [],
      expectedSummary: '允许重试',
      sourceRefs: [],
    },
    {
      id: 'TP-3',
      title: '直接挂层测试点',
      module: '订单',
      category: 'boundary',
      priority: 'P2',
      riskLevel: 'LOW',
      status: 'draft',
      requirementIds: ['REQ-2'],
      ruleIds: [],
      designMethods: [],
      coverageDimensions: [],
      interfaceRefs: [],
      expectedSummary: '直接校验',
      sourceRefs: [],
    },
  ],
};

function installTree() {
  server.use(http.get(`${RUN}/tree`, () => HttpResponse.json(TREE)));
}

describe('TreeView', () => {
  it('renders the nested hierarchy with counts and risk badges', async () => {
    installTree();

    renderWithProviders(
      <TreeView projectId="P1" runId="RUN-1" type="test_points" />,
    );

    expect(await screen.findByText('订单')).toBeInTheDocument();
    expect(screen.getByText('系统')).toBeInTheDocument();
    expect(screen.getByText('超时取消')).toBeInTheDocument();
    expect(screen.getByText('REQ-1 超时取消')).toBeInTheDocument();
    expect(screen.getByText('REQ-2 直接挂层')).toBeInTheDocument();

    expect(screen.getAllByText('3 项')).toHaveLength(1);
    expect(screen.getAllByText('2 项')).toHaveLength(3);
    expect(screen.getAllByText('1 项')).toHaveLength(2);
    expect(screen.getAllByText('高风险').length).toBeGreaterThanOrEqual(4);
  });

  it('collapses and expands children', async () => {
    installTree();

    renderWithProviders(
      <TreeView projectId="P1" runId="RUN-1" type="test_points" />,
    );

    await screen.findByText('系统');
    fireEvent.click(screen.getByRole('button', { name: '折叠 订单' }));

    expect(screen.queryByText('系统')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开 订单' }));
    expect(screen.getByText('系统')).toBeInTheDocument();
  });

  it('places a small requirement directly under its layer', async () => {
    installTree();

    renderWithProviders(
      <TreeView projectId="P1" runId="RUN-1" type="test_points" />,
    );

    await screen.findByText('系统');

    const nested = screen
      .getByRole('button', { name: 'REQ-1 超时取消' })
      .closest('[role="treeitem"]');
    const direct = screen
      .getByRole('button', { name: 'REQ-2 直接挂层' })
      .closest('[role="treeitem"]');

    expect(nested).toHaveAttribute('aria-level', '4');
    expect(direct).toHaveAttribute('aria-level', '3');
  });
});

describe('TestPointsView tree filtering', () => {
  it('filters the table to the selected node leaves', async () => {
    installTree();
    server.use(
      http.get(`${RUN}/views/test-points`, () =>
        HttpResponse.json(TEST_POINTS),
      ),
    );

    renderWithProviders(<TestPointsView projectId="P1" runId="RUN-1" />);
    await screen.findByText('TP-3');

    fireEvent.click(screen.getByRole('button', { name: '树形' }));
    await screen.findByText('系统');

    fireEvent.click(screen.getByRole('button', { name: '系统' }));

    expect(await screen.findByText('TP-1')).toBeInTheDocument();
    expect(screen.getByText('TP-2')).toBeInTheDocument();
    expect(screen.queryByText('TP-3')).not.toBeInTheDocument();
  });
});
