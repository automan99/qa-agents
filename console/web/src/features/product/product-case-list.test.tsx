import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import type { ProductCaseSummary } from '../../api/types';
import { renderWithProviders } from '../../test/render';
import { ProductCaseList } from './ProductCaseList';

function makeCase(index: number): ProductCaseSummary {
  return {
    id: `CASE-${index}`,
    caseCode: `TC-${index}`,
    title: `用例 ${index}`,
    modulePath: '登录',
    caseType: 'functional',
    priority: 'P1',
    testMethod: '等价类',
    status: 'ready',
    tags: [],
    file: `cases/CASE-${index}.yaml`,
    legacy: false,
  };
}

describe('ProductCaseList', () => {
  it('paginates a long case list', () => {
    const cases = Array.from({ length: 25 }, (_, index) =>
      makeCase(index + 1),
    );
    renderWithProviders(<ProductCaseList cases={cases} onOpen={() => {}} />);

    expect(screen.getByText('用例 1')).toBeInTheDocument();
    expect(screen.queryByText('用例 21')).not.toBeInTheDocument();
    expect(screen.getByText('共 25 条')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(screen.getByText('用例 21')).toBeInTheDocument();
    expect(screen.queryByText('用例 1')).not.toBeInTheDocument();
  });

  it('returns to the first page when the search changes', () => {
    const cases = Array.from({ length: 60 }, (_, index) =>
      makeCase(index + 1),
    );
    renderWithProviders(<ProductCaseList cases={cases} onOpen={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: '第 3 页' }));
    expect(screen.getByText('用例 41')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('搜索用例'), {
      target: { value: '用例' },
    });

    expect(screen.getByText('用例 1')).toBeInTheDocument();
    expect(screen.queryByText('用例 41')).not.toBeInTheDocument();
  });
});
