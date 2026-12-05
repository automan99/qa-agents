import { useQuery } from '@tanstack/react-query';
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
import { apiErrorMessage, asStringArray, textOrDash } from './format';
import type { ArtifactViewProps } from './RequirementsView';

const FILE = 'automation-review-report.json';

interface ReviewFinding {
  code: string;
  severity: string;
  message: string;
  case_id?: string | null;
  evidence?: string[];
}

interface AutomationReviewReport {
  artifact_type?: string;
  reviewer_role: string;
  verdict: 'pass' | 'fail';
  input_manifest_hash: string;
  findings?: ReviewFinding[];
  target_artifacts?: string[];
  checked_at?: string;
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === 'not_found')
  );
}

function severityTone(severity: string | undefined): BadgeTone {
  switch ((severity ?? '').toLowerCase()) {
    case 'blocker':
      return 'danger';
    case 'warning':
      return 'warning';
    case 'info':
      return 'accent';
    default:
      return 'neutral';
  }
}

function Evidence({ values }: { values: string[] }) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="break-all font-mono text-xs">{values.join(', ')}</span>
  );
}

const FINDING_COLUMNS: DataTableColumn<ReviewFinding>[] = [
  {
    key: 'code',
    header: '代码',
    render: (finding) => (
      <span className="font-mono text-xs">{textOrDash(finding.code)}</span>
    ),
  },
  {
    key: 'severity',
    header: '严重度',
    render: (finding) => (
      <Badge tone={severityTone(finding.severity)}>
        {textOrDash(finding.severity)}
      </Badge>
    ),
  },
  {
    key: 'case_id',
    header: '用例',
    render: (finding) => (
      <span className="font-mono text-xs">{textOrDash(finding.case_id)}</span>
    ),
  },
  {
    key: 'message',
    header: '说明',
    render: (finding) => textOrDash(finding.message),
  },
  {
    key: 'evidence',
    header: '证据',
    render: (finding) => (
      <Evidence values={asStringArray(finding.evidence)} />
    ),
  },
];

export function AutomationReviewView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['automation-review-report', projectId, runId],
    queryFn: () =>
      getArtifact<AutomationReviewReport>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载自动化评审报告" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有自动化评审报告"
          description="自动化评审产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '自动化评审报告加载失败')}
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
        title="该运行还没有自动化评审报告"
        description="自动化评审产物尚未生成。"
      />
    );
  }

  const findings = Array.isArray(report.findings) ? report.findings : [];
  const targets = asStringArray(report.target_artifacts);
  const verdict = report.verdict;
  const failed = verdict === 'fail';

  return (
    <div className="space-y-4">
      {failed ? (
        <div
          role="alert"
          className="rounded-[18px] border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-5 py-4"
        >
          <h3 className="text-[13.5px] font-semibold text-[var(--danger)]">
            评审未通过
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--text)]">
            自动化评审判定为 fail，存在阻塞项，需修复后重新评审。
          </p>
        </div>
      ) : null}

      <Card
        title="自动化评审"
        actions={
          <Badge tone={failed ? 'danger' : 'success'}>
            {textOrDash(verdict)}
          </Badge>
        }
      >
        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold text-[var(--text-muted)]">
              评审角色
            </dt>
            <dd className="mt-1 text-sm">{textOrDash(report.reviewer_role)}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-[var(--text-muted)]">
              评审时间
            </dt>
            <dd className="mt-1 text-sm">{textOrDash(report.checked_at)}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs font-semibold text-[var(--text-muted)]">
              输入清单哈希
            </dt>
            <dd className="mt-1">
              <span
                className="inline-block max-w-[18rem] truncate align-bottom font-mono text-xs text-[var(--text-muted)]"
                title={report.input_manifest_hash}
              >
                {textOrDash(report.input_manifest_hash)}
              </span>
            </dd>
          </div>
        </dl>
      </Card>

      <Card title={`评审发现（${findings.length}）`}>
        <DataTable
          columns={FINDING_COLUMNS}
          rows={findings}
          getKey={(finding) =>
            `${finding.code}-${finding.case_id ?? 'none'}-${finding.message}`
          }
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有评审发现。</p>
          }
        />
      </Card>

      <Card title={`目标产物（${targets.length}）`}>
        {targets.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有目标产物。</p>
        ) : (
          <ul className="space-y-1">
            {targets.map((target) => (
              <li key={target} className="break-all font-mono text-xs">
                {target}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
