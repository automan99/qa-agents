import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { MarkdownPreview } from './MarkdownPreview';
import { RequirementPage } from './RequirementPage';

const requirementDetail = {
  id: '交易/订单退款',
  name: '订单退款',
  caseCount: 1,
  draftCount: null,
  publishedCount: null,
  scriptCount: 1,
  unlinkedScriptCount: 0,
  designFileCount: 1,
  hasDesign: true,
  lastCommit: null,
  uncommitted: false,
  linkedRun: null,
  designFiles: [
    {
      path: 'specs/交易/订单退款/design.md',
      size: 12,
      modifiedAt: '2026-12-05T00:00:00Z',
    },
  ],
  cases: [],
  scripts: [],
  keywordFiles: [],
  resourceFiles: [],
  commits: [],
  linkedRuns: [],
};

const requirementUrl =
  '/product/requirement?path=' + encodeURIComponent('交易/订单退款');

describe('RequirementPage', () => {
  it('shows requirement tabs and previews a design file', async () => {
    server.use(
      http.get('/api/product/requirement', () =>
        HttpResponse.json(requirementDetail),
      ),
      http.get('/api/product/file', () =>
        HttpResponse.json({
          path: 'specs/交易/订单退款/design.md',
          size: 12,
          modifiedAt: '2026-12-05T00:00:00Z',
          kind: 'design',
          text: '# 退款设计\n',
          binary: false,
          truncated: false,
        }),
      ),
    );
    renderWithProviders(<RequirementPage />, { route: requirementUrl });
    expect(
      await screen.findByRole('heading', { name: '交易/订单退款' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '设计' }));
    fireEvent.click(await screen.findByText(/design\.md/));
    expect(
      await screen.findByRole('heading', { name: '退款设计' }),
    ).toBeInTheDocument();
  });

  it('shows the linked-runs empty state', async () => {
    server.use(
      http.get('/api/product/requirement', () =>
        HttpResponse.json(requirementDetail),
      ),
    );
    renderWithProviders(<RequirementPage />, { route: requirementUrl });
    fireEvent.click(await screen.findByRole('tab', { name: '关联运行' }));
    expect(await screen.findByText('暂无关联运行')).toBeInTheDocument();
  });

  it('renders markdown headings, bullets, and fenced code', () => {
    renderWithProviders(
      <MarkdownPreview
        source={'# 退款设计\n\n- 前置条件\n\n```py\nprint(1)\n```\n'}
      />,
    );
    expect(
      screen.getByRole('heading', { name: '退款设计' }),
    ).toBeInTheDocument();
    expect(screen.getByText('前置条件')).toBeInTheDocument();
    expect(screen.getByText('print(1)')).toBeInTheDocument();
  });
});
