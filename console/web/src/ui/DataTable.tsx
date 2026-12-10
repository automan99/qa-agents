import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';
import { Pagination } from './Pagination';
import { usePagination } from './usePagination';

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  render?: (row: T) => ReactNode;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  getKey: (row: T) => string;
  empty?: ReactNode;
  /** Rows per page. Defaults to 20; pagination hides when everything fits. */
  pageSize?: number;
  /** Changing this value returns the table to the first page (e.g. a filter). */
  resetKey?: unknown;
}

function cellValue(row: unknown, key: string): unknown {
  if (row && typeof row === 'object') {
    return (row as Record<string, unknown>)[key];
  }
  return undefined;
}

function formatCell(row: unknown, key: string): ReactNode {
  const value = cellValue(row, key);
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value);
  }
  return '—';
}

export function DataTable<T>({
  columns,
  rows,
  getKey,
  empty,
  pageSize,
  resetKey,
}: DataTableProps<T>) {
  const pagination = usePagination(rows, { pageSize, resetKey });

  if (rows.length === 0) {
    return <>{empty ?? <EmptyState title="暂无数据" />}</>;
  }

  return (
    <>
      <div className="overflow-x-auto overflow-y-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full text-[13px]">
          <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pagination.pageItems.map((row) => (
              <tr
                key={getKey(row)}
                className="border-t border-[var(--border)] align-top transition-colors hover:bg-[var(--surface-2)]"
              >
                {columns.map((column) => (
                  <td key={column.key} className="px-4 py-3.5">
                    {column.render
                      ? column.render(row)
                      : formatCell(row, column.key)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination
        page={pagination.page}
        pageCount={pagination.pageCount}
        total={pagination.total}
        pageSize={pagination.pageSize}
        onPageChange={pagination.setPage}
        onPageSizeChange={pagination.setPageSize}
      />
    </>
  );
}
