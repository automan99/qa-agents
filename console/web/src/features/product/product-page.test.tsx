import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ProductPage } from './ProductPage';

const overview = {
  productRoot: '/product',
  pluginRoot: '/plugin',
  productDirs: {
    cases: 'cases',
    specs: 'specs',
    keywords: 'keywords',
    resources: 'resources',
  },
  branch: 'main',
  lastCommit: null,
  gitAvailable: true,
  uncommittedCount: 0,
  counts: {
    requirements: 1,
    cases: 1,
    scripts: 1,
    designFiles: 0,
    keywordFiles: 0,
    resourceFiles: 0,
  },
  requirements: [
    {
      id: '交易/订单退款',
      name: '订单退款',
      caseCount: 1,
      draftCount: null,
      publishedCount: null,
      scriptCount: 1,
      unlinkedScriptCount: 0,
      designFileCount: 0,
      hasDesign: false,
      lastCommit: null,
      uncommitted: false,
      linkedRun: null,
    },
  ],
  warnings: [],
};

const cases = [
  {
    id: 'TC-RF-001',
    caseCode: 'TC-RF-001',
    title: '全额退款后订单状态变为已退款',
    modulePath: '退款流程',
    caseType: '功能用例',
    priority: 'Level1',
    testMethod: '—',
    status: null,
    tags: [],
    file: 'cases/交易/订单退款/cases.yaml',
    legacy: false,
  },
];

describe('ProductPage', () => {
  it('browses requirements and lists cases', async () => {
    server.use(
      http.get('/api/product/overview', () => HttpResponse.json(overview)),
      http.get('/api/product/cases', () =>
        HttpResponse.json({ items: cases, warnings: [] }),
      ),
    );
    renderWithProviders(<ProductPage />, { route: '/product' });

    expect(
      await screen.findByRole('heading', { name: '产品' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('交易')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /订单退款/ }));
    expect(await screen.findByText('TC-RF-001')).toBeInTheDocument();
    expect(
      screen.getByText('全额退款后订单状态变为已退款'),
    ).toBeInTheDocument();
    expect(screen.getByText('未关联')).toBeInTheDocument();
  });

  it('filters the case list by id or title', async () => {
    server.use(
      http.get('/api/product/overview', () => HttpResponse.json(overview)),
      http.get('/api/product/cases', () =>
        HttpResponse.json({ items: cases, warnings: [] }),
      ),
    );
    renderWithProviders(<ProductPage />, { route: '/product' });
    fireEvent.click(await screen.findByRole('button', { name: /订单退款/ }));
    const search = await screen.findByLabelText('搜索用例');
    fireEvent.change(search, { target: { value: '不存在' } });
    expect(screen.queryByText('TC-RF-001')).not.toBeInTheDocument();
  });

  it('opens a case detail from the list', async () => {
    server.use(
      http.get('/api/product/overview', () => HttpResponse.json(overview)),
      http.get('/api/product/cases', () =>
        HttpResponse.json({ items: cases, warnings: [] }),
      ),
      http.get('/api/product/case', () =>
        HttpResponse.json({
          ...cases[0],
          requirement: '交易/订单退款',
          preconditions: ['订单已支付'],
          steps: [{ action: '调用退款接口', expected: '退款申请创建成功' }],
          postconditions: [],
          testData: [],
          requirementIds: [],
          testPointIds: [],
          designMethod: null,
          demandId: null,
          extensionFields: {},
          raw: '- case_code: TC-RF-001\n',
          script: null,
        }),
      ),
    );
    renderWithProviders(<ProductPage />, { route: '/product' });
    fireEvent.click(await screen.findByRole('button', { name: /订单退款/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'TC-RF-001' }));
    expect(await screen.findByText('订单已支付')).toBeInTheDocument();
  });

  it('renders an empty product state', async () => {
    server.use(
      http.get('/api/product/overview', () =>
        HttpResponse.json({
          ...overview,
          requirements: [],
          counts: { ...overview.counts, requirements: 0 },
        }),
      ),
    );
    renderWithProviders(<ProductPage />, { route: '/product' });
    expect(
      await screen.findByText('产品根没有可浏览的正式产物'),
    ).toBeInTheDocument();
    expect(screen.getByText(/cases\//)).toBeInTheDocument();
  });
});
