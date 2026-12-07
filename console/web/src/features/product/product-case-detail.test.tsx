import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ProductCaseDetail } from './ProductCaseDetail';
import { tokenizePythonLine } from './CodeBlock';

const summary = {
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
};

const detail = {
  ...summary,
  requirement: '交易/订单退款',
  preconditions: ['订单已支付', '订单未超过售后期'],
  steps: [{ action: '调用退款接口', expected: '退款申请创建成功' }],
  postconditions: [],
  testData: [{ amount: 199 }],
  requirementIds: ['REQ-RF-001'],
  testPointIds: ['TP-RF-001'],
  designMethod: '等价类',
  demandId: null,
  extensionFields: {},
  raw: '- case_code: TC-RF-001\n  name: 全额退款后订单状态变为已退款\n',
  script: { path: 'cases/交易/订单退款/test_TC_RF_001.py', inferred: true },
};

function scriptResponse() {
  return {
    path: detail.script.path,
    size: 10,
    modifiedAt: '2026-12-05T00:00:00Z',
    linkedCaseIds: ['TC-RF-001'],
    inferred: true,
    text: 'def test_refund():\n    assert True\n',
    binary: false,
    truncated: false,
  };
}

describe('ProductCaseDetail', () => {
  it('renders structured fields and the YAML view', async () => {
    server.use(
      http.get('/api/product/case', () => HttpResponse.json(detail)),
      http.get('/api/product/script', () =>
        HttpResponse.json(scriptResponse()),
      ),
    );
    renderWithProviders(
      <ProductCaseDetail
        requirement="交易/订单退款"
        summary={summary}
        onBack={() => {}}
      />,
    );

    expect(await screen.findByText('订单已支付')).toBeInTheDocument();
    expect(screen.getByText('调用退款接口')).toBeInTheDocument();
    expect(screen.getByText('退款申请创建成功')).toBeInTheDocument();

    const preconditions = screen.getByText('前置条件');
    const steps = screen.getByText('测试步骤');
    const testData = screen.getByText('测试数据');
    expect(
      preconditions.compareDocumentPosition(steps) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      steps.compareDocumentPosition(testData) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole('columnheader', { name: 'amount' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '199' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'YAML' }));
    expect(screen.getByText(/case_code: TC-RF-001/)).toBeInTheDocument();
  });

  it('shows inferred script and copies its path', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    server.use(
      http.get('/api/product/case', () => HttpResponse.json(detail)),
      http.get('/api/product/script', () =>
        HttpResponse.json(scriptResponse()),
      ),
    );
    renderWithProviders(
      <ProductCaseDetail
        requirement="交易/订单退款"
        summary={summary}
        onBack={() => {}}
      />,
    );
    fireEvent.click(await screen.findByRole('tab', { name: '脚本' }));
    expect(await screen.findByText('按命名推断')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '复制路径' }));
    expect(writeText).toHaveBeenCalledWith(detail.script.path);
  });

  it('shows a legacy banner for legacy cases', async () => {
    server.use(
      http.get('/api/product/case', () =>
        HttpResponse.json({ ...detail, legacy: true, caseCode: null }),
      ),
    );
    renderWithProviders(
      <ProductCaseDetail
        requirement="交易/订单退款"
        summary={{ ...summary, legacy: true }}
        onBack={() => {}}
      />,
    );
    expect(await screen.findByText(/需导入 \/ 需迁移/)).toBeInTheDocument();
  });

  it('tokenizes Python keywords, strings, and comments', () => {
    expect(tokenizePythonLine('def test_refund():  # smoke')).toEqual([
      { text: 'def', kind: 'keyword' },
      { text: ' test_refund():  ', kind: 'plain' },
      { text: '# smoke', kind: 'comment' },
    ]);
  });
});
