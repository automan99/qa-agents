import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { renderWithProviders } from '../test/render';
import { DataTable } from './DataTable';
import { Paginated } from './Paginated';
import { Pagination } from './Pagination';
import { usePagination } from './usePagination';

function makeItems(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index + 1);
}

describe('usePagination', () => {
  it('returns the first page with totals', () => {
    const { result } = renderHook(() =>
      usePagination(makeItems(25), { pageSize: 10 }),
    );

    expect(result.current.page).toBe(1);
    expect(result.current.pageCount).toBe(3);
    expect(result.current.total).toBe(25);
    expect(result.current.pageItems).toEqual(makeItems(10));
  });

  it('moves to another page', () => {
    const { result } = renderHook(() =>
      usePagination(makeItems(25), { pageSize: 10 }),
    );

    act(() => result.current.setPage(2));

    expect(result.current.page).toBe(2);
    expect(result.current.pageItems).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  });

  it('clamps to the last page when the data shrinks', () => {
    const { result, rerender } = renderHook(
      ({ items }: { items: number[] }) =>
        usePagination(items, { pageSize: 10 }),
      { initialProps: { items: makeItems(25) } },
    );

    act(() => result.current.setPage(3));
    rerender({ items: makeItems(12) });

    expect(result.current.page).toBe(2);
    expect(result.current.pageCount).toBe(2);
    expect(result.current.pageItems).toEqual([11, 12]);
  });

  it('returns to the first page when the reset key changes', () => {
    const { result, rerender } = renderHook(
      ({ resetKey }: { resetKey: string }) =>
        usePagination(makeItems(25), { pageSize: 10, resetKey }),
      { initialProps: { resetKey: 'all' } },
    );

    act(() => result.current.setPage(3));
    rerender({ resetKey: 'filtered' });

    expect(result.current.page).toBe(1);
  });

  it('changes the page size and returns to the first page', () => {
    const { result } = renderHook(() =>
      usePagination(makeItems(25), { pageSize: 10 }),
    );

    act(() => result.current.setPage(2));
    act(() => result.current.setPageSize(20));

    expect(result.current.page).toBe(1);
    expect(result.current.pageSize).toBe(20);
    expect(result.current.pageItems).toHaveLength(20);
  });
});

describe('Pagination', () => {
  it('renders nothing when everything fits on one page', () => {
    const { container } = renderWithProviders(
      <Pagination
        page={1}
        pageCount={1}
        total={5}
        pageSize={20}
        onPageChange={() => {}}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('shows totals and drives page changes', () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    renderWithProviders(
      <Pagination
        page={2}
        pageCount={3}
        total={45}
        pageSize={20}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />,
    );

    expect(screen.getByText('共 45 条')).toBeInTheDocument();
    expect(screen.getByText('第 2 / 3 页')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(onPageChange).toHaveBeenLastCalledWith(3);

    fireEvent.click(screen.getByRole('button', { name: '第 1 页' }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);

    fireEvent.change(screen.getByLabelText('每页条数'), {
      target: { value: '50' },
    });
    expect(onPageSizeChange).toHaveBeenCalledWith(50);
  });

  it('disables the arrows at the edges', () => {
    renderWithProviders(
      <Pagination
        page={1}
        pageCount={3}
        total={45}
        pageSize={20}
        onPageChange={() => {}}
      />,
    );

    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下一页' })).toBeEnabled();
  });
});

interface Row {
  id: number;
  name: string;
}

const columns = [{ key: 'name', header: '名称' }];

describe('DataTable pagination', () => {
  it('paginates rows and keeps the header', () => {
    const rows = makeItems(25).map((id) => ({ id, name: `规则 ${id}` }));
    renderWithProviders(
      <DataTable<Row>
        columns={columns}
        rows={rows}
        getKey={(row) => String(row.id)}
        pageSize={10}
      />,
    );

    expect(screen.getByRole('columnheader', { name: '名称' })).toBeInTheDocument();
    expect(screen.getByText('规则 1')).toBeInTheDocument();
    expect(screen.queryByText('规则 11')).not.toBeInTheDocument();
    expect(screen.getByText('共 25 条')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(screen.queryByText('规则 1')).not.toBeInTheDocument();
    expect(screen.getByText('规则 11')).toBeInTheDocument();
  });
});

describe('Paginated', () => {
  it('renders one page of items and pages through the rest', () => {
    renderWithProviders(
      <Paginated
        items={makeItems(15)}
        pageSize={10}
        renderItems={(items) => (
          <ul aria-label="编号">
            {items.map((item) => (
              <li key={item}>{`编号 ${item}`}</li>
            ))}
          </ul>
        )}
      />,
    );

    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText('编号 10')).toBeInTheDocument();
    expect(screen.queryByText('编号 11')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('编号 11')).toBeInTheDocument();
  });
});
