import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { getRunGates } from '../../api/endpoints';
import type {
  CoverageObligationRowView,
  CoverageSummaryView,
  GateDetailView,
} from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage } from '../artifacts/format';
import { formatTime, statusLabel, statusTone } from './status';

export interface RunGatesViewProps {
  projectId: string;
  runId: string;
}

function isPass(status: string): boolean {
  return ['pass', 'passed', 'succeeded', 'success'].includes(
    status.toLowerCase(),
  );
}

function isFail(status: string): boolean {
  return ['fail', 'failed', 'error', 'blocked'].includes(
    status.toLowerCase(),
  );
}

function GateRow({
  gate,
  expanded,
  onToggle,
}: {
  gate: GateDetailView;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-3 text-left text-sm hover:bg-[var(--surface-muted)]"
      >
        <span className="w-12 shrink-0 font-mono text-xs font-semibold">
          {gate.id}
        </span>
        <Badge tone={statusTone(gate.status)}>
          {statusLabel(gate.status)}
        </Badge>
        <span className="text-xs text-[var(--text-muted)]">
          {gate.checked_at ? `检查于 ${formatTime(gate.checked_at)}` : '未检查'}
        </span>
        <span className="ml-auto text-xs text-[var(--text-muted)]">
          阻塞 {gate.blockers.length} · 提醒 {gate.warnings.length}
        </span>
        <span aria-hidden="true" className="text-xs text-[var(--text-muted)]">
          {expanded ? '▾' : '▸'}
        </span>
      </button>
      {expanded ? (
        <div className="space-y-3 border-b border-[var(--border)] bg-[var(--surface-muted)] px-4 py-3 text-sm">
          {gate.blockers.length > 0 ? (
            <ul aria-label={`${gate.id} 阻塞项`} className="space-y-1">
              {gate.blockers.map((blocker) => (
                <li key={blocker} className="flex gap-2">
                  <span aria-hidden="true" className="text-[var(--danger)]">
                    ✕
                  </span>
                  <span className="min-w-0 break-words">{blocker}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[var(--text-muted)]">无阻塞项</p>
          )}
          {gate.warnings.length > 0 ? (
            <ul aria-label={`${gate.id} 提醒项`} className="space-y-1">
              {gate.warnings.map((warning) => (
                <li key={warning} className="flex gap-2">
                  <span aria-hidden="true" className="text-[var(--warning)]">
                    !
                  </span>
                  <span className="min-w-0 break-words">{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function CoverageTable({
  coverage,
}: {
  coverage: CoverageSummaryView;
}) {
  if (coverage.items.length === 0) {
    return (
      <Card title="覆盖义务（G3）">
        <p className="text-sm text-[var(--text-muted)]">暂无覆盖义务明细。</p>
      </Card>
    );
  }
  return (
    <Card
      title="覆盖义务（G3）"
      actions={
        <span className="text-xs text-[var(--text-muted)]">
          已覆盖 {coverage.counts.covered} · 豁免 {coverage.counts.waived} ·
          不适用 {coverage.counts.notApplicable} · 未覆盖{' '}
          {coverage.counts.uncovered}
        </span>
      }
    >
      <Paginated
        items={coverage.items}
        renderItems={(pageItems) => (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-medium">义务</th>
                  <th className="py-2 pr-3 font-medium">风险</th>
                  <th className="py-2 pr-3 font-medium">状态</th>
                  <th className="py-2 pr-3 font-medium">关联测试点</th>
                  <th className="py-2 font-medium">关联用例</th>
                </tr>
              </thead>
              <tbody>
                {pageItems.map((item: CoverageObligationRowView) => (
              <tr
                key={item.id || item.coverageItem}
                className="border-b border-[var(--border)] last:border-b-0"
              >
                <td className="py-2 pr-3">
                  <span className="font-mono text-xs text-[var(--text-muted)]">
                    {item.id}
                  </span>
                  <span className="ml-2">{item.coverageItem}</span>
                </td>
                <td className="py-2 pr-3">{item.riskLevel || '—'}</td>
                <td className="py-2 pr-3">
                  <Badge tone={statusTone(item.status)}>
                    {statusLabel(item.status)}
                  </Badge>
                </td>
                <td className="py-2 pr-3 font-mono text-xs">
                  {item.testPointIds.length > 0
                    ? item.testPointIds.join('、')
                    : '—'}
                </td>
                <td className="py-2 font-mono text-xs">
                  {item.testCaseIds.length > 0
                    ? item.testCaseIds.join('、')
                    : '—'}
                </td>
              </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      />
    </Card>
  );
}

export function RunGatesView({ projectId, runId }: RunGatesViewProps) {
  const query = useQuery({
    queryKey: ['run-gates', projectId, runId],
    queryFn: () => getRunGates(projectId, runId),
  });
  const [expandedId, setExpandedId] = useState<string | null | undefined>(
    undefined,
  );

  if (query.isPending) {
    return <Spinner label="加载门禁" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '门禁加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const items = query.data?.items ?? [];
  const coverage = query.data?.coverage ?? null;
  const warnings = query.data?.warnings ?? [];
  if (items.length === 0 && coverage === null && warnings.length === 0) {
    return (
      <EmptyState
        title="暂无门禁信息"
        description="该运行尚未写入 gates/<GATE>.json。"
      />
    );
  }

  const pass = items.filter((gate) => isPass(gate.status)).length;
  const fail = items.filter((gate) => isFail(gate.status)).length;
  const pending = items.length - pass - fail;
  const blockerTotal = items.reduce(
    (total, gate) => total + gate.blockers.length,
    0,
  );
  const warningTotal = items.reduce(
    (total, gate) => total + gate.warnings.length,
    0,
  );
  const firstFail = items.find((gate) => isFail(gate.status))?.id ?? null;
  const activeId = expandedId === undefined ? firstFail : expandedId;
  const failedG4 = items.some(
    (gate) => gate.id === 'G4' && isFail(gate.status),
  );

  return (
    <div className="space-y-4">
      <Card title="门禁汇总">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <span className="font-semibold">{pass} 通过</span>
          <span className="font-semibold text-[var(--danger)]">
            {fail} 未通过
          </span>
          <span className="text-[var(--text-muted)]">{pending} 待定</span>
          <span className="ml-auto text-xs text-[var(--text-muted)]">
            阻塞 {blockerTotal} 项 · 提醒 {warningTotal} 项
          </span>
        </div>
        <p className="mt-2 text-xs text-[var(--text-muted)]">
          门禁结果来自工具面写入的{' '}
          <span className="font-mono">gates/&lt;GATE&gt;.json</span>
          ，控制台只展示，不重算。
        </p>
        {failedG4 ? (
          <p className="mt-2 text-sm">
            <Link
              to={`/runs/${encodeURIComponent(
                projectId,
              )}/${encodeURIComponent(runId)}/waivers`}
              className="font-medium text-[var(--accent-ink)] hover:underline"
            >
              去核对豁免
            </Link>
          </p>
        ) : null}
        {warnings.length > 0 ? (
          <ul className="mt-2 space-y-1 text-xs text-[var(--warning)]">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}
      </Card>

      <Card title="门禁检查">
        {items.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">暂无门禁记录。</p>
        ) : (
          <Paginated
            items={items}
            resetKey={`${projectId}/${runId}`}
            renderItems={(pageItems) => (
              <ul aria-label="门禁列表" className="-mx-5 -my-5">
                {pageItems.map((gate) => (
                  <GateRow
                    key={gate.id}
                    gate={gate}
                    expanded={activeId === gate.id}
                    onToggle={() =>
                      setExpandedId(activeId === gate.id ? null : gate.id)
                    }
                  />
                ))}
              </ul>
            )}
          />
        )}
      </Card>

      {coverage !== null ? <CoverageTable coverage={coverage} /> : null}
    </div>
  );
}
