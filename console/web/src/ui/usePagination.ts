import { useEffect, useMemo, useState } from 'react';

export const DEFAULT_PAGE_SIZE = 20;
export const PAGE_SIZE_OPTIONS = [20, 50, 100];

export interface UsePaginationOptions {
  pageSize?: number;
  /** Changing this value returns the list to the first page (e.g. a filter). */
  resetKey?: unknown;
}

export interface UsePaginationResult<T> {
  page: number;
  pageCount: number;
  pageItems: T[];
  pageSize: number;
  total: number;
  setPage: (page: number) => void;
  setPageSize: (pageSize: number) => void;
}

export function usePagination<T>(
  items: T[],
  { pageSize: initialPageSize = DEFAULT_PAGE_SIZE, resetKey }: UsePaginationOptions = {},
): UsePaginationResult<T> {
  const [pageSize, setPageSizeState] = useState(initialPageSize);
  const [page, setPageState] = useState(1);

  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const effectivePage = Math.min(Math.max(page, 1), pageCount);

  useEffect(() => {
    setPageState(1);
  }, [resetKey]);

  useEffect(() => {
    if (page > pageCount) {
      setPageState(pageCount);
    }
  }, [page, pageCount]);

  const pageItems = useMemo(
    () => items.slice((effectivePage - 1) * pageSize, effectivePage * pageSize),
    [items, effectivePage, pageSize],
  );

  function setPage(next: number) {
    setPageState(Math.min(Math.max(1, next), pageCount));
  }

  function setPageSize(next: number) {
    setPageSizeState(next);
    setPageState(1);
  }

  return {
    page: effectivePage,
    pageCount,
    pageItems,
    pageSize,
    total,
    setPage,
    setPageSize,
  };
}
