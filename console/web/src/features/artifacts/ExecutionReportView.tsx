import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiError } from '../../api/client';
import { getArtifact } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { DataTable } from '../../ui/DataTable';
import type { DataTableColumn } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage, textOrDash } from './format';
import type { ArtifactViewProps } from './RequirementsView';

const FILE = 'execution-report-ir.json';

const STATUS_KEYS = [
  'passed',
  'failed',
  'skipped',
  'error',
  'blocked',
] as const;

const STATUS_LABELS: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  error: '错误',
  skipped: '跳过',
  blocked: '阻断',
};

interface EvidenceEntry {
  kind?: string;
  path?: string;
  hash?: string | null;
}

interface ExecutionResult {
  case_id: string;
  code_artifact?: string;
  status?: string;
  duration_ms?: number;
  failure_category?: string | null;
  skip_reason?: string | null;
  message?: string | null;
  evidence?: EvidenceEntry[];
  retry_of?: string | null;
}

interface ExecutionRun {
  run_id: string;
  adapter?: string;
  adapter_version?: string;
  engine?: string;
  engine_version?: string | null;
  env_fingerprint?: string | null;
  code_manifest_hash?: string | null;
  started_at?: string;
  finished_at?: string;
  results?: ExecutionResult[];
  artifacts?: EvidenceEntry[];
  metadata?: Record<string, unknown>;
}

interface ExecutionReportIr {
  artifact_type?: string;
  runs?: ExecutionRun[];
  warnings?: string[];
}

interface ResultRow extends ExecutionResult {
  row_key: string;
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 ||
      error.code === 'not_found' ||
      error.code === 'artifact_not_found')
  );
}

function statusTone(status: string | undefined): BadgeTone {
  switch ((status ?? '').toLowerCase()) {
    case 'passed':
      return 'success';
    case 'failed':
    case 'error':
      return 'danger';
    case 'blocked':
      return 'warning';
    default:
      return 'neutral';
  }
}

function durationText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${Math.round(value)} ms`
    : '—';
}

function countStatuses(
  results: ExecutionResult[],
): Record<string, number> {
  const counts: Record<string, number> = {
    passed: 0,
    failed: 0,
    skipped: 0,
    error: 0,
    blocked: 0,
  };
  for (const result of results) {
    const status =
      typeof result.status === 'string' ? result.status.toLowerCase() : '';
    if (status in counts) {
      counts[status] += 1;
    }
  }
  return counts;
}

function collectEvidence(run: ExecutionRun): EvidenceEntry[] {
  const items: EvidenceEntry[] = [];
  if (Array.isArray(run.artifacts)) {
    items.push(...run.artifacts);
  }
  for (const result of Array.isArray(run.results) ? run.results : []) {
    if (Array.isArray(result.evidence)) {
      items.push(...result.evidence);
    }
  }
  return items;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold text-[var(--text-muted)]">
        {label}
      </dt>
      <dd className="mt-1 text-sm">{children}</dd>
    </div>
  );
}

function SummaryTiles({
  entries,
}: {
  entries: { label: string; value: number }[];
}) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {entries.map((entry) => (
        <div
          key={entry.label}
          className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2"
        >
          <dt className="text-xs text-[var(--text-muted)]">{entry.label}</dt>
          <dd className="mt-1 font-mono text-lg font-semibold">
            {entry.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const RESULT_COLUMNS: DataTableColumn<ResultRow>[] = [
  {
    key: 'case_id',
    header: '用例',
    render: (row) => (
      <span className="font-mono text-xs">{textOrDash(row.case_id)}</span>
    ),
  },
  {
    key: 'code_artifact',
    header: '代码产物',
    render: (row) => (
      <span className="break-all font-mono text-xs">
        {textOrDash(row.code_artifact)}
      </span>
    ),
  },
  {
    key: 'status',
    header: '状态',
    render: (row) => (
      <Badge tone={statusTone(row.status)}>{textOrDash(row.status)}</Badge>
    ),
  },
  {
    key: 'failure_category',
    header: '失败分类',
    render: (row) => textOrDash(row.failure_category),
  },
  {
    key: 'duration_ms',
    header: '耗时',
    render: (row) => durationText(row.duration_ms),
  },
  {
    key: 'skip_reason',
    header: '跳过原因',
    render: (row) => textOrDash(row.skip_reason),
  },
  {
    key: 'message',
    header: '消息',
    render: (row) => (
      <span className="break-all">{textOrDash(row.message)}</span>
    ),
  },
];

function EvidenceList({ items }: { items: EvidenceEntry[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-[var(--text-muted)]">没有证据文件。</p>;
  }
  return (
    <ul aria-label="证据列表" className="space-y-1">
      {items.map((item, index) => (
        <li
          key={`${textOrDash(item.path)}-${index}`}
          className="flex flex-wrap items-baseline gap-2 text-xs"
        >
          <Badge tone="neutral">{textOrDash(item.kind)}</Badge>
          <span className="break-all font-mono">{textOrDash(item.path)}</span>
          {typeof item.hash === 'string' && item.hash ? (
            <code className="break-all text-[var(--text-muted)]">
              {item.hash}
            </code>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function ExecutionReportView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['execution-report', projectId, runId],
    queryFn: () =>
      getArtifact<ExecutionReportIr>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载执行报告" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有执行报告"
          description="执行报告产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '执行报告加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const report = query.data?.data;
  const runs: ExecutionRun[] =
    report && Array.isArray(report.runs) ? report.runs : [];
  if (!report || runs.length === 0) {
    return (
      <EmptyState
        title="执行报告为空"
        description="该执行报告没有任何运行记录。"
      />
    );
  }

  const allResults = runs.flatMap((run) =>
    Array.isArray(run.results) ? run.results : [],
  );
  const totals = countStatuses(allResults);
  const warnings = Array.isArray(report.warnings) ? report.warnings : [];

  return (
    <div className="space-y-4">
      <Card
        title="执行报告"
        actions={<Badge tone="neutral">{runs.length} 次运行</Badge>}
      >
        <SummaryTiles
          entries={[
            { label: '结果总数', value: allResults.length },
            { label: '通过', value: totals.passed },
            { label: '失败', value: totals.failed },
            { label: '错误', value: totals.error },
            { label: '跳过', value: totals.skipped },
            { label: '阻断', value: totals.blocked },
          ]}
        />
        {warnings.length > 0 ? (
          <div className="mt-4">
            <p className="text-xs font-semibold text-[var(--text-muted)]">
              告警
            </p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-[var(--warning)]">
              {warnings.map((warning, index) => (
                <li key={`${warning}-${index}`} className="break-all">
                  {warning}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Card>

      {runs.map((run, runIndex) => {
        const results: ExecutionResult[] = Array.isArray(run.results)
          ? run.results
          : [];
        const counts = countStatuses(results);
        const evidence = collectEvidence(run);
        const rows: ResultRow[] = results.map((result, index) => ({
          ...result,
          row_key: `${result.case_id ?? 'result'}-${index}`,
        }));

        return (
          <Card
            key={run.run_id ?? `run-${runIndex}`}
            title={
              <span className="flex flex-wrap items-baseline gap-2">
                <span className="font-mono text-xs text-[var(--text-muted)]">
                  {textOrDash(run.run_id)}
                </span>
                <span className="text-sm font-semibold">
                  {textOrDash(run.adapter)}
                </span>
              </span>
            }
            actions={<Badge tone="accent">{textOrDash(run.engine)}</Badge>}
          >
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Fact label="适配器版本">
                {textOrDash(run.adapter_version)}
              </Fact>
              <Fact label="引擎版本">
                {textOrDash(run.engine_version)}
              </Fact>
              <Fact label="开始时间">{textOrDash(run.started_at)}</Fact>
              <Fact label="结束时间">{textOrDash(run.finished_at)}</Fact>
              <Fact label="环境指纹">
                <span className="block break-all font-mono text-xs">
                  {textOrDash(run.env_fingerprint)}
                </span>
              </Fact>
              <Fact label="代码清单哈希">
                <span className="block break-all font-mono text-xs">
                  {textOrDash(run.code_manifest_hash)}
                </span>
              </Fact>
            </dl>

            <div className="mt-4 flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-[var(--text-muted)]">状态统计</span>
              {STATUS_KEYS.map((status) => (
                <Badge key={status} tone={statusTone(status)}>
                  {STATUS_LABELS[status]} {counts[status]}
                </Badge>
              ))}
            </div>

            <h3 className="mt-5 text-xs font-semibold text-[var(--text-muted)]">
              结果（{rows.length}）
            </h3>
            <div className="mt-2">
              <DataTable
                columns={RESULT_COLUMNS}
                rows={rows}
                getKey={(row) => row.row_key}
                empty={
                  <p className="text-sm text-[var(--text-muted)]">
                    该运行没有结果记录。
                  </p>
                }
              />
            </div>

            <h3 className="mt-5 text-xs font-semibold text-[var(--text-muted)]">
              证据（{evidence.length}）
            </h3>
            <div className="mt-2">
              <EvidenceList items={evidence} />
            </div>
          </Card>
        );
      })}
    </div>
  );
}
