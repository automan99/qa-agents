import { useMemo, useState } from 'react';
import type { ReviewMark, TestCaseView, TestPointView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Paginated } from '../../ui/Paginated';
import { priorityTone, riskText, riskTone } from '../artifacts/format';

export interface ReviewItemRow {
  id: string;
  title: string;
  module: string;
  priority?: string;
  riskLevel?: string;
  kind: 'test_point' | 'test_case' | 'artifact';
  raw: TestPointView | TestCaseView | Record<string, unknown> | null;
}

export interface ReviewItemsProps {
  items: ReviewItemRow[];
  marks: ReviewMark[];
  disabled?: boolean;
  onOpen: (itemId: string, problem?: boolean) => void;
  visibleIds?: Set<string>;
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, 'zh-CN', { numeric: true });
}

export function ReviewItems({
  items,
  marks,
  disabled = false,
  onOpen,
  visibleIds,
}: ReviewItemsProps) {
  const [search, setSearch] = useState('');
  const [module, setModule] = useState('');
  const [onlyProblems, setOnlyProblems] = useState(false);

  const markedIds = useMemo(
    () => new Set(marks.map((item) => item.item_id)),
    [marks],
  );
  const modules = useMemo(
    () =>
      Array.from(
        new Set(items.map((item) => item.module).filter((value) => value)),
      ).sort(compareText),
    [items],
  );

  const needle = search.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (visibleIds && !visibleIds.has(item.id)) {
      return false;
    }
    if (module && item.module !== module) {
      return false;
    }
    if (onlyProblems && !markedIds.has(item.id)) {
      return false;
    }
    if (!needle) {
      return true;
    }
    return (
      item.id.toLowerCase().includes(needle) ||
      item.title.toLowerCase().includes(needle) ||
      item.module.toLowerCase().includes(needle)
    );
  });

  const resetKey = `${search}|${module}|${onlyProblems}|${
    visibleIds ? [...visibleIds].sort().join('|') : 'all'
  }`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="搜索评审条目"
          placeholder="搜索 ID、标题或模块"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-9 w-56 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 text-sm"
        />
        <select
          aria-label="模块筛选"
          value={module}
          onChange={(event) => setModule(event.target.value)}
          className="h-9 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 text-sm"
        >
          <option value="">全部模块</option>
          {modules.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={onlyProblems}
            onChange={(event) => setOnlyProblems(event.target.checked)}
          />
          只看有问题
        </label>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title="没有匹配的条目"
          description="请调整搜索或筛选条件。"
        />
      ) : (
        <Paginated
          items={filtered}
          resetKey={resetKey}
          renderItems={(pageItems) => {
            const pageGroups = new Map<string, ReviewItemRow[]>();
            for (const item of pageItems) {
              const key = item.module || '未分模块';
              const bucket = pageGroups.get(key);
              if (bucket) {
                bucket.push(item);
              } else {
                pageGroups.set(key, [item]);
              }
            }
            return (
              <div className="space-y-4">
                {Array.from(pageGroups.entries()).map(([name, rows]) => (
            <section key={name}>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {name}
              </h3>
              <ul
                aria-label={`${name} 评审条目`}
                className="divide-y divide-[var(--border)] overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]"
              >
                {rows.map((item) => {
                  const marked = markedIds.has(item.id);
                  return (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center gap-2 px-3 py-2.5"
                    >
                      <button
                        type="button"
                        aria-label={`${item.id} 有问题`}
                        aria-pressed={marked}
                        disabled={disabled}
                        onClick={() => onOpen(item.id, !marked)}
                        className={[
                          'grid h-7 w-7 place-items-center rounded-full border text-sm',
                          marked
                            ? 'border-[var(--danger)] text-[var(--danger)]'
                            : 'border-[var(--border-strong)] text-[var(--text-muted)]',
                          'disabled:cursor-not-allowed disabled:opacity-50',
                        ].join(' ')}
                      >
                        <span aria-hidden="true">{marked ? '●' : '○'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpen(item.id, marked ? false : undefined)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <span className="font-mono text-xs text-[var(--text-muted)]">
                          {item.id}
                        </span>
                        <span className="ml-2 text-sm">{item.title}</span>
                      </button>
                      {item.priority ? (
                        <Badge tone={priorityTone(item.priority)}>
                          {item.priority}
                        </Badge>
                      ) : null}
                      {item.riskLevel ? (
                        <Badge tone={riskTone(item.riskLevel)}>
                          {riskText(item.riskLevel)}
                        </Badge>
                      ) : null}
                      <Badge tone={marked ? 'danger' : 'neutral'}>
                        {marked ? '有问题' : '合格'}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            </section>
                ))}
              </div>
            );
          }}
        />
      )}
    </div>
  );
}
