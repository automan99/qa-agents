import { Fragment, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getRuns } from '../../api/endpoints';
import type { RunListItem, RunSignals } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Pagination } from '../../ui/Pagination';
import { Spinner } from '../../ui/Spinner';
import { usePagination } from '../../ui/usePagination';
import { formatTime, statusLabel, statusTone } from './status';

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '加载运行列表失败';
}

function runDetailPath(item: RunListItem): string {
  return `/runs/${encodeURIComponent(item.projectId)}/${encodeURIComponent(
    item.runId,
  )}`;
}

function unique(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort(
    (left, right) => left.localeCompare(right, 'zh-CN'),
  );
}

function TodoBadge({ signals }: { signals: RunSignals | null }) {
  if (signals === null) {
    return <Badge tone="neutral">未知</Badge>;
  }
  if (signals.todoCount === 0) {
    return <span className="text-[var(--text-faint)]">—</span>;
  }
  const tone =
    signals.tone === 'danger'
      ? 'danger'
      : signals.tone === 'warning'
        ? 'warning'
        : 'neutral';
  const title = `评审 ${signals.breakdown.reviews} · 决策 ${signals.breakdown.decisions} · 门禁 ${signals.breakdown.gates}`;
  return (
    <Badge tone={tone}>
      <span title={title}>{signals.todoCount}</span>
    </Badge>
  );
}

function RunRow({
  item,
  showProject,
}: {
  item: RunListItem;
  showProject: boolean;
}) {
  return (
    <tr className="border-t border-[var(--border)] align-top transition-colors hover:bg-[var(--surface-2)]">
      <td className="px-4 py-3">
        <Link
          to={runDetailPath(item)}
          className="whitespace-nowrap font-mono text-[11.5px] font-medium text-[var(--accent)] hover:underline"
        >
          {item.runId}
        </Link>
        {item.hasReport ? (
          <Link
            to={`${runDetailPath(item)}/report`}
            className="ml-2 whitespace-nowrap text-[11px] text-[var(--accent)] hover:underline"
          >
            报告
          </Link>
        ) : null}
        <div className="mt-0.5 text-[10.5px] text-[var(--text-faint)]">
          {item.dag || '—'}
        </div>
      </td>
      {showProject ? (
        <td className="px-4 py-3 text-[var(--text-muted)]">{item.projectId}</td>
      ) : null}
      <td className="px-4 py-3">
        <Badge tone={statusTone(item.state)}>{statusLabel(item.state)}</Badge>
      </td>
      <td className="px-4 py-3">{item.currentPhase ?? '—'}</td>
      <td className="px-4 py-3">
        <TodoBadge signals={item.signals} />
      </td>
      <td className="px-4 py-3 text-[var(--text-muted)]">
        {formatTime(item.lastEventAt ?? item.updatedAt)}
      </td>
    </tr>
  );
}

function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-9 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[12px] outline-none focus:border-[var(--border-strong)]"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function RunListPage() {
  const query = useQuery({ queryKey: ['runs'], queryFn: getRuns });
  const [grouped, setGrouped] = useState(true);
  const [project, setProject] = useState('all');
  const [state, setState] = useState('all');
  const [dag, setDag] = useState('all');
  const [phase, setPhase] = useState('all');
  const [onlyTodos, setOnlyTodos] = useState(false);
  const [search, setSearch] = useState('');

  const items = query.data?.items ?? [];
  const projects = useMemo(
    () => unique(items.map((item) => item.projectId)),
    [items],
  );
  const states = useMemo(() => unique(items.map((item) => item.state)), [items]);
  const dags = useMemo(() => unique(items.map((item) => item.dag)), [items]);
  const phases = useMemo(
    () => unique(items.map((item) => item.currentPhase)),
    [items],
  );

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return items.filter((item) => {
      if (project !== 'all' && item.projectId !== project) return false;
      if (state !== 'all' && item.state !== state) return false;
      if (dag !== 'all' && item.dag !== dag) return false;
      if (phase !== 'all' && item.currentPhase !== phase) return false;
      if (onlyTodos && (item.signals?.todoCount ?? 0) === 0) return false;
      if (
        needle !== '' &&
        !item.runId.toLowerCase().includes(needle) &&
        !item.projectId.toLowerCase().includes(needle)
      ) {
        return false;
      }
      return true;
    });
  }, [items, project, state, dag, phase, onlyTodos, search]);

  const projectTotals = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of filtered) {
      totals.set(item.projectId, (totals.get(item.projectId) ?? 0) + 1);
    }
    return totals;
  }, [filtered]);

  const pagination = usePagination(filtered, {
    resetKey: `${project}|${state}|${dag}|${phase}|${onlyTodos}|${search}`,
  });

  const pageGroups = useMemo(() => {
    const map = new Map<string, RunListItem[]>();
    for (const item of pagination.pageItems) {
      const rows = map.get(item.projectId) ?? [];
      rows.push(item);
      map.set(item.projectId, rows);
    }
    return [...map.entries()].sort(([left], [right]) =>
      left.localeCompare(right, 'zh-CN'),
    );
  }, [pagination.pageItems]);

  const columnCount = grouped ? 5 : 6;

  return (
    <div className="min-w-0">
      <PageHeader
        title="运行列表"
        description="按项目分组。待办合并待评审、待决策与失败门禁为一项，点进去看明细。"
        actions={
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={grouped}
            onClick={() => setGrouped((value) => !value)}
          >
            {grouped ? '平铺' : '按项目分组'}
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select
          label="项目筛选"
          value={project}
          onChange={setProject}
          options={[
            { value: 'all', label: '全部项目' },
            ...projects.map((value) => ({ value, label: value })),
          ]}
        />
        <Select
          label="状态筛选"
          value={state}
          onChange={setState}
          options={[
            { value: 'all', label: '全部状态' },
            ...states.map((value) => ({ value, label: statusLabel(value) })),
          ]}
        />
        <Select
          label="DAG 筛选"
          value={dag}
          onChange={setDag}
          options={[
            { value: 'all', label: '全部 DAG' },
            ...dags.map((value) => ({ value, label: value })),
          ]}
        />
        <Select
          label="阶段筛选"
          value={phase}
          onChange={setPhase}
          options={[
            { value: 'all', label: '全部阶段' },
            ...phases.map((value) => ({ value, label: value })),
          ]}
        />
        <label className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[12px] text-[var(--text-muted)]">
          <input
            type="checkbox"
            aria-label="只看有待办"
            checked={onlyTodos}
            onChange={(event) => setOnlyTodos(event.target.checked)}
          />
          只看有待办
        </label>
        <input
          aria-label="搜索运行"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="搜索运行 ID / 项目"
          className="h-9 min-w-[180px] flex-1 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[12px] outline-none focus:border-[var(--border-strong)]"
        />
      </div>

      {query.isLoading ? (
        <Spinner label="加载运行列表" />
      ) : query.isError ? (
        <ErrorState
          message={errorMessage(query.error)}
          retry={() => {
            void query.refetch();
          }}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="暂无运行"
          description="还没有运行记录。在对话中启动一次设计或变更运行后，这里会显示它。"
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="没有匹配的运行"
          description="调整项目、状态或搜索条件后重试。"
        />
      ) : (
        <>
          <div className="overflow-x-auto rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
            <table className="w-full text-[13px]">
              <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">
                    运行
                  </th>
                  {!grouped ? (
                    <th scope="col" className="px-4 py-3 font-medium">
                      项目
                    </th>
                  ) : null}
                  <th scope="col" className="px-4 py-3 font-medium">
                    状态
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    当前阶段
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    待办
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    最近更新
                  </th>
                </tr>
              </thead>
              <tbody>
                {grouped
                  ? pageGroups.map(([projectId, rows]) => (
                      <Fragment key={projectId}>
                        <tr className="bg-[var(--surface-2)]">
                          <td
                            colSpan={columnCount}
                            className="px-4 py-2 text-[11.5px] font-medium text-[var(--text-muted)]"
                          >
                            {projectId} ·{' '}
                            {projectTotals.get(projectId) ?? rows.length} 个运行
                          </td>
                        </tr>
                        {rows.map((item) => (
                          <RunRow
                            key={`${item.projectId}/${item.runId}`}
                            item={item}
                            showProject={false}
                          />
                        ))}
                      </Fragment>
                    ))
                  : pagination.pageItems.map((item) => (
                      <RunRow
                        key={`${item.projectId}/${item.runId}`}
                        item={item}
                        showProject
                      />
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
      )}
    </div>
  );
}
