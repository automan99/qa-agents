import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { getArtifact } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import {
  apiErrorMessage,
  riskText,
  riskTone,
  textOrDash,
} from './format';
import type { ArtifactViewProps } from './RequirementsView';

const FILE = 'flake-report-ir.json';

interface FlakeCase {
  case_id: string;
  attempts?: number;
  statuses?: string[];
  passed_count?: number;
  failed_count?: number;
  error_count?: number;
  skipped_count?: number;
  blocked_count?: number;
  flaky?: boolean;
  pass_rate?: number;
  last_status?: string;
  risk?: string;
}

interface FlakeSummary {
  total?: number;
  flaky?: number;
  high_risk_flaky?: number;
  quarantined?: number;
}

interface FlakeReportIr {
  artifact_type?: string;
  cases?: FlakeCase[];
  summary?: FlakeSummary;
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

function passRateText(rate: unknown): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    return '—';
  }
  const percent = Math.round(rate * 1000) / 10;
  return `${percent}%`;
}

function countValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function isHighRiskFlaky(item: FlakeCase): boolean {
  return (
    Boolean(item.flaky) && (item.risk ?? '').toLowerCase() === 'high'
  );
}

function SummaryTiles({
  entries,
}: {
  entries: { label: string; value: number }[];
}) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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

function StatusBadges({ statuses }: { statuses?: string[] }) {
  const values = Array.isArray(statuses) ? statuses : [];
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {values.map((status) => (
        <Badge key={status} tone={statusTone(status)}>
          {status}
        </Badge>
      ))}
    </span>
  );
}

export function FlakeReportView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['flake-report', projectId, runId],
    queryFn: () => getArtifact<FlakeReportIr>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载 flake 报告" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有 flake 报告"
          description="flake 报告产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, 'flake 报告加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const report = query.data?.data;
  if (!report) {
    return (
      <EmptyState
        title="该运行还没有 flake 报告"
        description="flake 报告产物尚未生成。"
      />
    );
  }

  const cases: FlakeCase[] = Array.isArray(report.cases)
    ? report.cases
    : [];
  if (cases.length === 0) {
    return (
      <EmptyState
        title="还没有跨运行的 flake 数据"
        description="跨运行执行记录不足，暂时无法分析 flake。"
      />
    );
  }

  const summary = report.summary ?? {};

  return (
    <div className="space-y-4">
      <Card
        title="Flake 汇总"
        actions={<Badge tone="neutral">{cases.length} 个用例</Badge>}
      >
        <SummaryTiles
          entries={[
            { label: '总数', value: countValue(summary.total) },
            { label: 'Flaky', value: countValue(summary.flaky) },
            {
              label: '高风险 Flaky',
              value: countValue(summary.high_risk_flaky),
            },
            { label: '隔离', value: countValue(summary.quarantined) },
          ]}
        />
      </Card>

      <Card title="Flake 明细">
        <Paginated
          items={cases}
          renderItems={(pageCases) => (
            <div className="overflow-x-auto overflow-y-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
              <table className="w-full text-[13px]">
            <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
              <tr>
                <th
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  用例
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  风险
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  次数
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  通过率
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  状态
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  Flaky
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
                >
                  最近状态
                </th>
              </tr>
            </thead>
            <tbody>
              {pageCases.map((item, index) => {
                const highRisk = isHighRiskFlaky(item);
                return (
                  <tr
                    key={`${item.case_id ?? 'case'}-${index}`}
                    data-high-risk-flaky={highRisk ? 'true' : undefined}
                    className={[
                      'border-t border-[var(--border)] align-top transition-colors',
                      highRisk
                        ? 'bg-[var(--danger-soft)]'
                        : 'hover:bg-[var(--surface-2)]',
                    ].join(' ')}
                  >
                    <td className="px-4 py-3.5">
                      <span className="font-mono text-xs">
                        {textOrDash(item.case_id)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge tone={riskTone(item.risk)}>
                        {riskText(item.risk)}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5 font-mono">
                      {textOrDash(item.attempts)}
                    </td>
                    <td className="px-4 py-3.5 font-mono">
                      {passRateText(item.pass_rate)}
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadges statuses={item.statuses} />
                    </td>
                    <td className="px-4 py-3.5">
                      {item.flaky ? (
                        <Badge tone={highRisk ? 'danger' : 'warning'}>
                          Flaky
                        </Badge>
                      ) : (
                        <span className="text-[var(--text-muted)]">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge tone={statusTone(item.last_status)}>
                        {textOrDash(item.last_status)}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
              </table>
            </div>
          )}
        />
      </Card>
    </div>
  );
}
