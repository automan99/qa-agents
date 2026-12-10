import { Button } from './Button';
import { PAGE_SIZE_OPTIONS } from './usePagination';

export interface PaginationProps {
  page: number;
  pageCount: number;
  total: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
}

type PageEntry = number | 'gap';

function pageEntries(page: number, pageCount: number): PageEntry[] {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }

  const wanted = new Set([1, pageCount, page - 1, page, page + 1]);
  const pages = [...wanted]
    .filter((value) => value >= 1 && value <= pageCount)
    .sort((left, right) => left - right);

  const entries: PageEntry[] = [];
  for (const value of pages) {
    const previous = entries[entries.length - 1];
    if (typeof previous === 'number' && value - previous > 1) {
      entries.push('gap');
    }
    entries.push(value);
  }
  return entries;
}

export function Pagination({
  page,
  pageCount,
  total,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = PAGE_SIZE_OPTIONS,
}: PaginationProps) {
  if (pageCount <= 1) {
    return null;
  }

  return (
    <nav
      aria-label="分页"
      className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[12px] text-[var(--text-muted)]"
    >
      <div className="flex flex-wrap items-center gap-3">
        <span>共 {total} 条</span>
        <span>
          第 {page} / {pageCount} 页
        </span>
        {onPageSizeChange ? (
          <label className="inline-flex items-center gap-1.5">
            <span>每页</span>
            <select
              aria-label="每页条数"
              value={pageSize}
              onChange={(event) => onPageSizeChange(Number(event.target.value))}
              className="h-8 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 outline-none focus:border-[var(--border-strong)]"
            >
              {pageSizeOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
            <span>条</span>
          </label>
        ) : null}
      </div>

      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          aria-label="上一页"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          上一页
        </Button>
        {pageEntries(page, pageCount).map((entry, index) =>
          entry === 'gap' ? (
            <span key={`gap-${index}`} className="px-1" aria-hidden="true">
              …
            </span>
          ) : (
            <Button
              key={entry}
              variant={entry === page ? 'primary' : 'ghost'}
              size="sm"
              aria-label={`第 ${entry} 页`}
              aria-current={entry === page ? 'page' : undefined}
              onClick={() => onPageChange(entry)}
            >
              {entry}
            </Button>
          ),
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-label="下一页"
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
        >
          下一页
        </Button>
      </div>
    </nav>
  );
}
