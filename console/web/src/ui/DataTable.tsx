import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';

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
}: DataTableProps<T>) {
  if (rows.length === 0) {
    return <>{empty ?? <EmptyState title="暂无数据" />}</>;
  }

  return (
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
          {rows.map((row) => (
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
  );
}
