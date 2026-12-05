import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../../test/render';
import { HealthTab } from './HealthTab';

const baseRequirement = {
  caseCount: 0,
  draftCount: null,
  publishedCount: null,
  scriptCount: 0,
  unlinkedScriptCount: 0,
  designFileCount: 0,
  hasDesign: false,
  lastCommit: null,
  uncommitted: false,
  linkedRun: null,
};

const overviewWithSignals = {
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
  uncommittedCount: 1,
  counts: {
    requirements: 2,
    cases: 2,
    scripts: 1,
    designFiles: 1,
    keywordFiles: 0,
    resourceFiles: 0,
  },
  requirements: [
    {
      ...baseRequirement,
      id: '交易/订单退款',
      name: '订单退款',
      caseCount: 1,
      scriptCount: 1,
      unlinkedScriptCount: 1,
      uncommitted: true,
    },
    {
      ...baseRequirement,
      id: '会员/等级体系',
      name: '等级体系',
      caseCount: 1,
      hasDesign: true,
      designFileCount: 1,
    },
  ],
  warnings: [],
};

describe('HealthTab', () => {
  it('summarizes and filters requirements by health signals', () => {
    renderWithProviders(<HealthTab overview={overviewWithSignals} />, {
      route: '/product?tab=health',
    });
    expect(screen.getByText('需求总数')).toBeInTheDocument();
    expect(screen.getByText('交易/订单退款')).toBeInTheDocument();
    expect(screen.getByText('缺少设计文档')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '缺设计文档' }));
    expect(screen.queryByText('会员/等级体系')).not.toBeInTheDocument();
  });

  it('searches by requirement path', () => {
    renderWithProviders(<HealthTab overview={overviewWithSignals} />, {
      route: '/product?tab=health',
    });
    fireEvent.change(screen.getByLabelText('搜索需求'), {
      target: { value: '会员' },
    });
    expect(screen.queryByText('交易/订单退款')).not.toBeInTheDocument();
    expect(screen.getByText('会员/等级体系')).toBeInTheDocument();
  });
});
