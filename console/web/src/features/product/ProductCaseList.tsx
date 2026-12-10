import { useState } from 'react';
import type { ProductCaseSummary } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Paginated } from '../../ui/Paginated';
import { filterCases } from './tree';

export interface ProductCaseListProps {
  cases: ProductCaseSummary[];
  onOpen: (item: ProductCaseSummary) => void;
}

export function ProductCaseList({ cases, onOpen }: ProductCaseListProps) {
  const [query, setQuery] = useState('');
  const visible = filterCases(cases, query);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <label className="flex items-center gap-2">
        <span className="sr-only">搜索用例</span>
        <input
          aria-label="搜索用例"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索编号、标题或模块"
          className="h-9 w-full rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[12.5px] outline-none focus:border-[var(--border-strong)]"
        />
      </label>

      {visible.length === 0 ? (
        <EmptyState
          title="没有匹配的用例"
          description="调整搜索词，或选择其他需求。"
        />
      ) : (
        <Paginated
          items={visible}
          resetKey={query}
          renderItems={(pageItems) => (
            <div className="overflow-x-auto rounded-[18px] border border-[var(--border)]">
              <table className="w-full text-[13px]">
                <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">
                      编号
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      标题
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      模块
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      优先级
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      状态
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      最近执行
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((item) => (
                    <tr
                      key={`${item.file}#${item.id}`}
                      className="border-t border-[var(--border)] align-top transition-colors hover:bg-[var(--surface-2)]"
                    >
                      <td className="whitespace-nowrap px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onOpen(item)}
                          className="font-mono text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                        >
                          {item.caseCode ?? item.id}
                        </button>
                        {item.legacy ? (
                          <Badge tone="warning">legacy</Badge>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">{item.title}</td>
                      <td className="px-4 py-3 text-[var(--text-muted)]">
                        {item.modulePath}
                      </td>
                      <td className="px-4 py-3">{item.priority}</td>
                      <td className="px-4 py-3">
                        <Badge tone="neutral">
                          <span title="未关联运行，生命周期未知">未知</span>
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-[var(--text-muted)]">
                        未关联
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        />
      )}
    </div>
  );
}
