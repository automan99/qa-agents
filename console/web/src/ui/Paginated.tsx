import type { ReactNode } from 'react';
import { Pagination } from './Pagination';
import { usePagination } from './usePagination';

export interface PaginatedProps<T> {
  items: T[];
  renderItems: (items: T[]) => ReactNode;
  pageSize?: number;
  resetKey?: unknown;
}

/** Renders one page of an arbitrary list plus the shared pagination bar. */
export function Paginated<T>({
  items,
  renderItems,
  pageSize,
  resetKey,
}: PaginatedProps<T>) {
  const pagination = usePagination(items, { pageSize, resetKey });

  return (
    <>
      {renderItems(pagination.pageItems)}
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
