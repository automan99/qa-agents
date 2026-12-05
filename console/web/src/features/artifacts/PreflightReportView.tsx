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

const FILE = 'preflight-report-ir.json';

interface PreflightCheck {
  check: string;
  status?: string;
  detail?: string;
}

interface PreflightReportIr {
  artifact_type?: string;
  status?: string;
  quality_status?: string;
  provider?: string;
  provider_version?: string;
  env_fingerprint?: string | null;
  checks?: PreflightCheck[];
  blocking?: string[];
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 ||
      error.code === 'not_found' ||
      error.code === 'artifact_not_found')
  );
}

function checkTone(status: string | undefined): BadgeTone {
  switch ((status ?? '').toLowerCase()) {
    case 'pass':
      return 'success';
    case 'fail':
      return 'danger';
    case 'skipped':
      return 'neutral';
    default:
      return 'neutral';
  }
}

function checkText(status: string | undefined): string {
  switch ((status ?? '').toLowerCase()) {
    case 'pass':
      return '通过';
    case 'fail':
      return '未通过';
    case 'skipped':
      return '跳过';
    default:
      return textOrDash(status);
  }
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

const CHECK_COLUMNS: DataTableColumn<PreflightCheck>[] = [
  {
    key: 'check',
    header: '检查项',
    render: (check) => (
      <span className="font-mono text-xs">{textOrDash(check.check)}</span>
    ),
  },
  {
    key: 'status',
    header: '状态',
    render: (check) => (
      <Badge tone={checkTone(check.status)}>
        {checkText(check.status)}
      </Badge>
    ),
  },
  {
    key: 'detail',
    header: '详情',
    render: (check) => (
      <span className="break-all">{textOrDash(check.detail)}</span>
    ),
  },
];

export function PreflightReportView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['preflight-report', projectId, runId],
    queryFn: () =>
      getArtifact<PreflightReportIr>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载预检报告" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有预检报告"
          description="预检报告产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '预检报告加载失败')}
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
        title="该运行还没有预检报告"
        description="预检报告产物尚未生成。"
      />
    );
  }

  const passed = (report.status ?? '').toLowerCase() === 'pass';
  const checks: PreflightCheck[] = Array.isArray(report.checks)
    ? report.checks
    : [];
  const blocking: string[] = Array.isArray(report.blocking)
    ? report.blocking
    : [];

  return (
    <div className="space-y-4">
      {!passed ? (
        <div
          role="alert"
          className="rounded-[18px] border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-5 py-4"
        >
          <h3 className="text-[13.5px] font-semibold text-[var(--danger)]">
            预检未通过
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--text)]">
            存在阻断项，执行前需要先处理。本视图为只读。
          </p>
        </div>
      ) : null}

      <Card
        title="预检报告"
        actions={
          <Badge tone={passed ? 'success' : 'danger'}>
            {passed ? '通过' : '未通过'}
          </Badge>
        }
      >
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Provider">{textOrDash(report.provider)}</Fact>
          <Fact label="Provider 版本">
            {textOrDash(report.provider_version)}
          </Fact>
          <Fact label="质量状态">
            {textOrDash(report.quality_status)}
          </Fact>
          <Fact label="环境指纹">
            <span className="block break-all font-mono text-xs">
              {textOrDash(report.env_fingerprint)}
            </span>
          </Fact>
        </dl>
      </Card>

      <Card title={`检查项（${checks.length}）`}>
        <DataTable
          columns={CHECK_COLUMNS}
          rows={checks}
          getKey={(check) => textOrDash(check.check)}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有检查项。</p>
          }
        />
      </Card>

      <Card title={`阻断项（${blocking.length}）`}>
        {blocking.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">无阻断项。</p>
        ) : (
          <ul aria-label="阻断项" className="flex flex-wrap gap-1.5">
            {blocking.map((code, index) => (
              <li key={`${code}-${index}`}>
                <Badge tone="danger">{code}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
