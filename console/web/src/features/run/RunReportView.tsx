import { useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getRunReport, getRunReports } from '../../api/endpoints';
import type { ReportKind, RunStatus } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage } from '../artifacts/format';
import { MarkdownPreview } from '../product/MarkdownPreview';
import { formatTime, gateStatusLabel, statusTone } from './status';

export interface RunReportViewProps {
  projectId: string;
  runId: string;
  status: RunStatus;
}

type ViewMode = 'reading' | 'raw';

function gatePassed(value: string | undefined): boolean {
  return (value ?? '').toLowerCase() === 'pass';
}

const MODE_BUTTON_BASE =
  'rounded-full px-3 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50';
const MODE_BUTTON_ACTIVE =
  'bg-[var(--surface)] font-medium text-[var(--text)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]';
const MODE_BUTTON_IDLE = 'text-[var(--text-muted)] hover:text-[var(--text)]';

export function RunReportView({ projectId, runId, status }: RunReportViewProps) {
  const [selected, setSelected] = useState<ReportKind | null>(null);
  const [mode, setMode] = useState<ViewMode>('reading');

  const listQuery = useQuery({
    queryKey: ['run-reports', projectId, runId],
    queryFn: () => getRunReports(projectId, runId),
    enabled: Boolean(projectId && runId),
  });

  const items = listQuery.data?.items ?? [];
  const activeKind =
    selected ??
    items.find((item) => item.available)?.kind ??
    items[0]?.kind ??
    null;
  const activeSummary =
    items.find((item) => item.kind === activeKind) ?? null;

  const detailQuery = useQuery({
    queryKey: ['run-report', projectId, runId, activeKind],
    queryFn: () => getRunReport(projectId, runId, activeKind as ReportKind),
    enabled: Boolean(projectId && runId && activeKind),
  });

  if (listQuery.isPending) {
    return <Spinner label="加载报告列表" />;
  }
  if (listQuery.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(listQuery.error, '报告列表加载失败')}
        retry={() => {
          void listQuery.refetch();
        }}
      />
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title="报告尚未生成"
        description="该运行没有预期的最终报告。"
      />
    );
  }

  const summary = detailQuery.data ?? activeSummary;
  const gateValue = summary ? status.gates?.[summary.gateId] : undefined;
  const gateFailed = summary !== null && !gatePassed(gateValue);
  const markdown = detailQuery.data?.markdown ?? null;
  const available = summary?.available === true && markdown !== null;

  function download(): void {
    if (!summary || markdown === null) {
      return;
    }
    const blob = new Blob([markdown], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = summary.filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  let content: ReactNode;
  if (detailQuery.isPending) {
    content = <Spinner label="加载报告" />;
  } else if (detailQuery.isError) {
    content = (
      <ErrorState
        message={apiErrorMessage(detailQuery.error, '报告加载失败')}
        retry={() => {
          void detailQuery.refetch();
        }}
      />
    );
  } else if (!summary || !available) {
    content = (
      <EmptyState
        title="报告尚未生成"
        description={`预期文件：${summary?.filename ?? ''}`}
      />
    );
  } else if (mode === 'raw') {
    content = (
      <pre className="overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] p-3 font-mono text-[11.5px] whitespace-pre-wrap">
        {markdown}
      </pre>
    );
  } else {
    content = <MarkdownPreview source={markdown ?? ''} />;
  }

  return (
    <div className="space-y-4">
      {summary ? (
        <Card
          title={summary.title}
          actions={
            <Badge tone={statusTone(gateValue)}>
              {summary.gateId} {gateStatusLabel(gateValue)}
            </Badge>
          }
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
            <span className="break-all font-mono">{summary.filename}</span>
            <span>生成时间：{formatTime(summary.generatedAt)}</span>
          </div>
        </Card>
      ) : null}

      {gateFailed ? (
        <div
          role="alert"
          className="rounded-[var(--radius)] border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-4 py-3"
        >
          <p className="text-[13px] font-medium text-[var(--danger)]">
            最终门禁未通过，报告不可作为交付
          </p>
        </div>
      ) : null}

      {items.length > 1 ? (
        <div
          role="group"
          aria-label="报告切换"
          className="inline-flex gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-2)] p-0.5"
        >
          {items.map((item) => (
            <button
              key={item.kind}
              type="button"
              aria-pressed={item.kind === activeKind}
              onClick={() => setSelected(item.kind)}
              className={[
                MODE_BUTTON_BASE,
                item.kind === activeKind
                  ? MODE_BUTTON_ACTIVE
                  : MODE_BUTTON_IDLE,
              ].join(' ')}
            >
              {item.title}
            </button>
          ))}
        </div>
      ) : null}

      <Card
        title="报告正文"
        actions={
          <div className="inline-flex gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-2)] p-0.5">
            <button
              type="button"
              aria-pressed={mode === 'reading'}
              onClick={() => setMode('reading')}
              className={[
                MODE_BUTTON_BASE,
                mode === 'reading' ? MODE_BUTTON_ACTIVE : MODE_BUTTON_IDLE,
              ].join(' ')}
            >
              阅读
            </button>
            <button
              type="button"
              aria-pressed={mode === 'raw'}
              onClick={() => setMode('raw')}
              className={[
                MODE_BUTTON_BASE,
                mode === 'raw' ? MODE_BUTTON_ACTIVE : MODE_BUTTON_IDLE,
              ].join(' ')}
            >
              源文件
            </button>
            <button
              type="button"
              onClick={download}
              disabled={!available}
              className={[MODE_BUTTON_BASE, MODE_BUTTON_IDLE].join(' ')}
            >
              下载
            </button>
          </div>
        }
      >
        {content}
      </Card>
    </div>
  );
}
