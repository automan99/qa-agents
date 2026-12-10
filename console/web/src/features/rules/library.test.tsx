import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import type { RuleView } from '../../api/types';
import { RulesPage } from './index';

export const ruleFixtures: RuleView[] = [
  {
    id: 'R-01',
    name: '必须校验',
    scope: 'global',
    type: 'mandatory',
    priority: 10,
    category: 'api',
    enabled: true,
    version: '1',
    condition: ['always'],
    instruction: ['执行全局校验'],
    validation: ['校验通过'],
    file: 'rules/global/R-01.yaml',
    source: 'shipped',
    editable: false,
  },
  {
    id: 'R-02',
    name: '项目默认',
    scope: 'project',
    type: 'default',
    priority: 50,
    category: 'ui',
    enabled: false,
    version: '1',
    condition: [],
    instruction: ['渲染默认界面'],
    validation: [],
    file: 'rules/project/R-02.yaml',
    source: 'overlay',
    editable: true,
  },
  {
    id: 'R-03',
    name: '用户补充',
    scope: 'user',
    type: 'supplementary',
    priority: 80,
    category: 'api',
    enabled: true,
    version: '1',
    condition: [],
    instruction: [],
    validation: [],
    file: 'rules/user/R-03.yaml',
    source: 'overlay',
    editable: true,
  },
];

function mockRules(items: RuleView[] = ruleFixtures) {
  server.use(
    http.get('/api/rules', () => HttpResponse.json({ items })),
  );
}

describe('rules library', () => {
  it('renders the tabs and the rule table columns', async () => {
    mockRules();
    renderWithProviders(<RulesPage />);

    expect(screen.getByRole('tab', { name: '规则库' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '生效视图' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '冲突与告警' })).toBeInTheDocument();

    expect(await screen.findByText('必须校验')).toBeInTheDocument();
    for (const header of [
      'ID',
      '名称',
      '范围',
      '类型',
      '优先级',
      '状态',
      '来源',
      '文件',
    ]) {
      expect(
        screen.getByRole('columnheader', { name: header }),
      ).toBeInTheDocument();
    }
    expect(screen.getByText('rules/global/R-01.yaml')).toBeInTheDocument();
    expect(screen.getAllByText('内置').length).toBe(1);
    expect(screen.getAllByText('项目覆盖').length).toBe(2);
    expect(screen.getAllByText('启用').length).toBe(2);
    expect(screen.getByText('停用')).toBeInTheDocument();
  });

  it('disables editing for read-only shipped rules', async () => {
    mockRules();
    renderWithProviders(<RulesPage />);
    await screen.findByText('必须校验');
    expect(
      screen.getByRole('button', { name: '编辑规则 R-01' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '编辑规则 R-02' }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole('button', { name: '编辑规则 R-03' }),
    ).not.toBeDisabled();
  });

  it('filters by scope segment', async () => {
    mockRules();
    renderWithProviders(<RulesPage />);
    await screen.findByText('必须校验');

    fireEvent.click(screen.getByRole('button', { name: '全局' }));

    expect(screen.getByText('必须校验')).toBeInTheDocument();
    expect(screen.queryByText('项目默认')).not.toBeInTheDocument();
    expect(screen.queryByText('用户补充')).not.toBeInTheDocument();
  });

  it('filters by search text', async () => {
    mockRules();
    renderWithProviders(<RulesPage />);
    await screen.findByText('必须校验');

    fireEvent.change(screen.getByLabelText('搜索规则'), {
      target: { value: '默认' },
    });

    expect(screen.getByText('项目默认')).toBeInTheDocument();
    expect(screen.queryByText('必须校验')).not.toBeInTheDocument();
  });

  it('filters by type, category, and enabled status', async () => {
    mockRules();
    renderWithProviders(<RulesPage />);
    await screen.findByText('必须校验');

    fireEvent.change(screen.getByLabelText('类型筛选'), {
      target: { value: 'mandatory' },
    });
    expect(screen.getByText('必须校验')).toBeInTheDocument();
    expect(screen.queryByText('项目默认')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('类型筛选'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText('分类筛选'), {
      target: { value: 'ui' },
    });
    expect(screen.getByText('项目默认')).toBeInTheDocument();
    expect(screen.queryByText('必须校验')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('分类筛选'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText('启用筛选'), {
      target: { value: 'disabled' },
    });
    expect(screen.getByText('项目默认')).toBeInTheDocument();
    expect(screen.queryByText('必须校验')).not.toBeInTheDocument();
  });

  it('shows effective rules and their conflicts', async () => {
    mockRules();
    server.use(
      http.get('/api/rules/effective', () =>
        HttpResponse.json({
          selected: [ruleFixtures[0]],
          conflicts: ['R-01 与 R-02 在 api 类别冲突'],
        }),
      ),
    );
    renderWithProviders(<RulesPage />);

    fireEvent.click(screen.getByRole('tab', { name: '生效视图' }));

    expect(await screen.findByText('必须校验')).toBeInTheDocument();
    expect(
      screen.getByText('R-01 与 R-02 在 api 类别冲突'),
    ).toBeInTheDocument();
  });

  it('shows conflict strings in the conflicts tab', async () => {
    mockRules();
    server.use(
      http.get('/api/rules/conflicts', () =>
        HttpResponse.json({
          conflicts: ['R-02 覆盖了 R-01', 'R-03 缺少 instruction'],
        }),
      ),
    );
    renderWithProviders(<RulesPage />);

    fireEvent.click(screen.getByRole('tab', { name: '冲突与告警' }));

    expect(await screen.findByText('R-02 覆盖了 R-01')).toBeInTheDocument();
    expect(screen.getByText('R-03 缺少 instruction')).toBeInTheDocument();
  });

  it('renders an empty state when no rules exist', async () => {
    mockRules([]);
    renderWithProviders(<RulesPage />);

    expect(await screen.findByText('暂无规则')).toBeInTheDocument();
  });

  it('paginates a long rule table', async () => {
    const manyRules = Array.from({ length: 25 }, (_, index) => ({
      ...ruleFixtures[1],
      id: `RX-${index + 1}`,
      name: `批量规则 ${index + 1}`,
      file: `rules/user/RX-${index + 1}.yaml`,
    }));
    mockRules(manyRules);
    renderWithProviders(<RulesPage />);

    expect(await screen.findByText('批量规则 1')).toBeInTheDocument();
    expect(screen.queryByText('批量规则 21')).not.toBeInTheDocument();
    expect(screen.getByText('共 25 条')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(screen.getByText('批量规则 21')).toBeInTheDocument();
    expect(screen.queryByText('批量规则 1')).not.toBeInTheDocument();
  });

  it('renders the API error message and retries', async () => {
    let calls = 0;
    server.use(
      http.get('/api/rules', () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json(
            { error: 'boom', message: '读取规则失败' },
            { status: 500 },
          );
        }
        return HttpResponse.json({ items: ruleFixtures });
      }),
    );
    renderWithProviders(<RulesPage />);

    expect(await screen.findByText('读取规则失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('必须校验')).toBeInTheDocument();
  });
});
