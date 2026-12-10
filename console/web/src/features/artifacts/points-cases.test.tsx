import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { TestPointsView } from './TestPointsView';
import { TestCasesView } from './TestCasesView';
import { ArtifactsPanel } from './index';

const RUN = '/api/runs/P1/RUN-1';

const TEST_POINTS = {
  kind: 'test_points',
  items: [
    {
      id: 'TP-1',
      title: '密码错误提示',
      module: '登录',
      category: 'functional',
      priority: 'P0',
      riskLevel: 'HIGH',
      status: 'draft',
      requirementIds: ['R-01'],
      ruleIds: ['RULE-1'],
      designMethods: ['等价类'],
      coverageDimensions: ['正常登录', '错误密码'],
      interfaceRefs: [{ name: 'POST /login' }],
      expectedSummary: '提示密码错误',
      sourceRefs: [{ doc: 'req.md', section: '2.1' }],
    },
    {
      // Legacy test point: priority / riskLevel / expectedSummary are absent.
      id: 'TP-2',
      title: '遗留测试点',
      module: '订单',
      category: 'boundary',
      status: '',
      requirementIds: [],
      ruleIds: [],
      designMethods: [],
      coverageDimensions: [],
      interfaceRefs: [],
      sourceRefs: [],
    },
  ],
};

const TEST_CASES = {
  kind: 'test_cases',
  items: [
    {
      caseId: 'TC-1',
      title: '正确密码登录',
      module: '登录',
      priority: 'P1',
      testType: 'functional',
      designMethod: '等价类',
      preconditions: ['用户已注册'],
      testData: [{ user: 'alice' }],
      steps: ['输入账号', '点击登录'],
      expectedResults: ['登录成功', '返回令牌'],
      coverageDimensions: ['正常', '异常'],
      interfaceRefs: [{ name: 'POST /login' }],
      requirementIds: ['R-07'],
      testPointIds: ['TP-1'],
      riskLevel: 'MEDIUM',
      version: 2,
      changeStatus: 'Added',
      status: 'ready',
    },
  ],
};

describe('TestPointsView', () => {
  it('renders the table columns and legacy fallbacks', async () => {
    server.use(
      http.get(`${RUN}/views/test-points`, () =>
        HttpResponse.json(TEST_POINTS),
      ),
    );

    renderWithProviders(<TestPointsView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('TP-1')).toBeInTheDocument();
    for (const header of [
      'ID',
      '测试点',
      '优先级',
      '覆盖维度',
      '关联接口',
      '预期结果摘要',
      '风险',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: header }),
      ).toBeInTheDocument();
    }

    const table = screen.getByRole('table');
    expect(within(table).getByText('P0')).toBeInTheDocument();
    expect(within(table).getByText('正常登录')).toBeInTheDocument();
    expect(within(table).getByText('错误密码')).toBeInTheDocument();
    expect(within(table).getByText('POST /login')).toBeInTheDocument();
    expect(within(table).getByText('提示密码错误')).toBeInTheDocument();
    expect(within(table).getByText('高风险')).toBeInTheDocument();

    const legacyRow = screen.getByText('遗留测试点').closest('tr');
    expect(legacyRow).not.toBeNull();
    // Priority, coverage, interface, and expected summary all fall back.
    expect(
      within(legacyRow as HTMLElement).getAllByText('—').length,
    ).toBeGreaterThanOrEqual(4);
  });

  it('filters rows by category chips', async () => {
    server.use(
      http.get(`${RUN}/views/test-points`, () =>
        HttpResponse.json(TEST_POINTS),
      ),
    );

    renderWithProviders(<TestPointsView projectId="P1" runId="RUN-1" />);
    await screen.findByText('TP-1');

    fireEvent.click(
      screen.getByRole('button', { name: 'functional' }),
    );

    expect(screen.queryByText('遗留测试点')).not.toBeInTheDocument();
    expect(screen.getByText('TP-1')).toBeInTheDocument();
  });

  it('opens a detail drawer for a row', async () => {
    server.use(
      http.get(`${RUN}/views/test-points`, () =>
        HttpResponse.json(TEST_POINTS),
      ),
    );

    renderWithProviders(<TestPointsView projectId="P1" runId="RUN-1" />);
    await screen.findByText('TP-1');

    fireEvent.click(
      screen.getByRole('button', { name: '查看 TP-1' }),
    );

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('RULE-1')).toBeInTheDocument();
    expect(within(dialog).getByText('等价类')).toBeInTheDocument();
    expect(within(dialog).getByText(/req\.md/)).toBeInTheDocument();
  });

  it('renders an empty state when there are no test points', async () => {
    server.use(
      http.get(`${RUN}/views/test-points`, () =>
        HttpResponse.json({ kind: 'test_points', items: [] }),
      ),
    );

    renderWithProviders(<TestPointsView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('暂无测试点')).toBeInTheDocument();
  });
});

describe('TestCasesView', () => {
  it('renders case cards with results, steps, and traceability', async () => {
    server.use(
      http.get(`${RUN}/views/test-cases`, () =>
        HttpResponse.json(TEST_CASES),
      ),
    );

    renderWithProviders(<TestCasesView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('TC-1')).toBeInTheDocument();
    expect(screen.getByText('正确密码登录')).toBeInTheDocument();
    expect(screen.getByText('P1')).toBeInTheDocument();
    expect(screen.getByText('正常')).toBeInTheDocument();
    expect(screen.getByText('POST /login')).toBeInTheDocument();
    expect(screen.getByText('登录成功')).toBeInTheDocument();
    expect(screen.getByText('输入账号')).toBeInTheDocument();
    expect(screen.getByText('R-07 → TP-1')).toBeInTheDocument();

    const preconditions = screen.getByText('前置条件');
    const steps = screen.getByText('测试步骤');
    const expected = screen.getByText('预期结果');
    const testData = screen.getByText('测试数据');
    for (const [first, second] of [
      [preconditions, steps],
      [steps, expected],
      [expected, testData],
    ]) {
      expect(
        first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }

    expect(
      screen.getByRole('columnheader', { name: 'user' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'alice' })).toBeInTheDocument();
    expect(screen.queryByText('{"user":"alice"}')).not.toBeInTheDocument();
  });

  it('paginates long test case lists', async () => {
    const items = Array.from({ length: 25 }, (_, index) => ({
      ...TEST_CASES.items[0],
      caseId: `TC-${index + 1}`,
      title: `用例 ${index + 1}`,
    }));
    server.use(
      http.get(`${RUN}/views/test-cases`, () =>
        HttpResponse.json({ kind: 'test_cases', items }),
      ),
    );

    renderWithProviders(<TestCasesView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('用例 1')).toBeInTheDocument();
    expect(screen.queryByText('用例 21')).not.toBeInTheDocument();
    expect(screen.getByText('共 25 条')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(screen.getByText('用例 21')).toBeInTheDocument();
    expect(screen.queryByText('用例 1')).not.toBeInTheDocument();
  });

  it('renders nested or non-tabular test data as labelled blocks', async () => {
    server.use(
      http.get(`${RUN}/views/test-cases`, () =>
        HttpResponse.json({
          kind: 'test_cases',
          items: [
            {
              ...TEST_CASES.items[0],
              caseId: 'TC-2',
              testData: [
                { account_id: 'A-1', profile: { role: 'admin' } },
                'legacy-row',
              ],
            },
          ],
        }),
      ),
    );

    renderWithProviders(<TestCasesView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('TC-2')).toBeInTheDocument();
    expect(screen.getByText('数据集 1')).toBeInTheDocument();
    expect(screen.getByText('数据集 2')).toBeInTheDocument();
    expect(screen.getByText('account_id')).toBeInTheDocument();
    expect(
      screen.getByText(/"role": "admin"/, { selector: 'pre' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/"legacy-row"/, { selector: 'pre' }),
    ).toBeInTheDocument();
  });

  it('renders an empty state when there are no test cases', async () => {
    server.use(
      http.get(`${RUN}/views/test-cases`, () =>
        HttpResponse.json({ kind: 'test_cases', items: [] }),
      ),
    );

    renderWithProviders(<TestCasesView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('暂无测试用例')).toBeInTheDocument();
  });
});

describe('ArtifactsPanel view routing', () => {
  it('opens the test points renderer for the test_point_ir artifact', async () => {
    server.use(
      http.get(`${RUN}/artifacts`, () =>
        HttpResponse.json({
          items: [
            {
              key: 'test-point-ir.json',
              file: 'test-point-ir.json',
              artifactType: 'test_point_ir',
              size: 60,
              modifiedAt: '2026-12-04T00:00:00.000Z',
            },
          ],
        }),
      ),
      http.get(`${RUN}/views/test-points`, () =>
        HttpResponse.json(TEST_POINTS),
      ),
    );

    renderWithProviders(
      <ArtifactsPanel
        projectId="P1"
        runId="RUN-1"
        initialType="test_points"
      />,
    );

    expect(await screen.findByText('TP-1')).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: '测试点' }),
    ).toBeInTheDocument();
  });

  it('uses the canonical aggregate file for raw JSON mode', async () => {
    server.use(
      http.get(`${RUN}/artifacts`, () =>
        HttpResponse.json({
          items: [
            {
              key: 'cases/TC-1.json',
              file: 'cases/TC-1.json',
              artifactType: 'test_case_ir',
              size: 10,
              modifiedAt: '2026-12-04T00:00:00.000Z',
            },
            {
              key: 'test-case-ir.json',
              file: 'test-case-ir.json',
              artifactType: 'test_case_ir',
              size: 20,
              modifiedAt: '2026-12-04T00:00:00.000Z',
            },
          ],
        }),
      ),
      http.get(`${RUN}/views/test-cases`, () =>
        HttpResponse.json(TEST_CASES),
      ),
      http.get(`${RUN}/artifacts/test-case-ir.json`, () =>
        HttpResponse.json({
          key: 'test-case-ir.json',
          artifactType: 'test_case_ir',
          data: { rawMarker: 'aggregate-cases' },
        }),
      ),
    );

    renderWithProviders(
      <ArtifactsPanel projectId="P1" runId="RUN-1" initialType="test_cases" />,
    );
    await screen.findByText('TC-1');

    fireEvent.click(screen.getByRole('tab', { name: 'JSON' }));

    expect(
      await screen.findByText(/aggregate-cases/),
    ).toBeInTheDocument();
  });
});
