import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ProductOverview, RequirementSummary } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Paginated } from '../../ui/Paginated';
import { Tabs } from '../../ui/Tabs';
import { formatTime } from './format';

type HealthFilter = 'all' | 'uncommitted' | 'missing_design' | 'unlinked_scripts';

const FILTERS: { id: HealthFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'uncommitted', label: '有未提交改动' },
  { id: 'missing_design', label: '缺设计文档' },
  { id: 'unlinked_scripts', label: '脚本未关联' },
];

function matchesFilter(item: RequirementSummary, filter: HealthFilter): boolean {
  switch (filter) {
    case 'uncommitted':
      return item.uncommitted;
    case 'missing_design':
      return !item.hasDesign;
    case 'unlinked_scripts':
      return item.unlinkedScriptCount > 0;
    default:
      return true;
  }
}

function HealthBadges({ item }: { item: RequirementSummary }) {
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {!item.hasDesign ? <Badge tone="warning">缺少设计文档</Badge> : null}
      {item.uncommitted ? <Badge tone="danger">有未提交改动</Badge> : null}
      {item.unlinkedScriptCount > 0 ? (
        <Badge tone="warning">脚本未关联</Badge>
      ) : null}
    </div>
  );
}

export function HealthTab({ overview }: { overview: ProductOverview }) {
  const [filter, setFilter] = useState<HealthFilter>('all');
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const items = overview.requirements.filter(
    (item) =>
      matchesFilter(item, filter) &&
      (needle === '' ||
        item.id.toLowerCase().includes(needle) ||
        item.name.toLowerCase().includes(needle)),
  );

  const stats = [
    { label: '需求总数', value: overview.counts.requirements },
    { label: '正式用例数', value: overview.counts.cases },
    { label: 'pytest 脚本数', value: overview.counts.scripts },
    { label: '未提交文件数', value: overview.uncommittedCount },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
          >
            <p className="text-[12px] text-[var(--text-muted)]">{stat.label}</p>
            <p className="mt-1 text-[24px] font-semibold leading-none">
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          tabs={FILTERS}
          value={filter}
          onChange={(id) => setFilter(id as HealthFilter)}
        />
        <input
          aria-label="搜索需求"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索需求路径…"
          className="h-9 w-full rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[12.5px] outline-none focus:border-[var(--border-strong)] sm:w-64"
        />
      </div>

      <Paginated
        items={items}
        resetKey={`${filter}|${query}`}
        renderItems={(pageItems) => (
          <div className="overflow-x-auto rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
            <table className="w-full text-[13px]">
              <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3 font-medium">需求</th>
                  <th className="px-4 py-3 font-medium">用例</th>
                  <th className="px-4 py-3 font-medium">脚本</th>
                  <th className="px-4 py-3 font-medium">设计</th>
                  <th className="px-4 py-3 font-medium">最近提交</th>
                  <th className="px-4 py-3 font-medium">未提交</th>
                  <th className="px-4 py-3 font-medium">关联运行</th>
                </tr>
              </thead>
              <tbody>
                {pageItems.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-[var(--text-muted)]"
                    >
                      没有匹配的需求
                    </td>
                  </tr>
                ) : (
                  pageItems.map((item) => (
                <tr
                  key={item.id}
                  className="border-t border-[var(--border)] align-top"
                >
                  <td className="px-4 py-3">
                    <Link
                      to={`/product/requirement?path=${encodeURIComponent(item.id)}`}
                      className="font-medium text-[var(--accent)] hover:underline"
                    >
                      {item.id}
                    </Link>
                    <HealthBadges item={item} />
                  </td>
                  <td className="px-4 py-3">
                    <div>{item.caseCount}</div>
                    <div className="text-[11px] text-[var(--text-faint)]">
                      未知
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div>{item.scriptCount}</div>
                    <div className="text-[11px] text-[var(--text-faint)]">
                      未关联 {item.unlinkedScriptCount}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {item.hasDesign ? `${item.designFileCount} 个文件` : '缺少'}
                  </td>
                  <td className="px-4 py-3">
                    {item.lastCommit ? (
                      <span className="font-mono text-[11.5px]">
                        {item.lastCommit.shortSha} ·{' '}
                        {formatTime(item.lastCommit.at)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {item.uncommitted ? '有' : '无'}
                  </td>
                  <td className="px-4 py-3">
                    {item.linkedRun
                      ? `${item.linkedRun.projectId}/${item.linkedRun.runId}`
                      : '未关联'}
                  </td>
                </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      />
    </div>
  );
}
