import { Fragment } from 'react';
import type { ReactNode } from 'react';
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
  asStringArray,
  riskText,
  riskTone,
  textOrDash,
} from './format';
import type { ArtifactViewProps } from './RequirementsView';

const FILE = 'automation-coverage-ir.json';
const RISK_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;

interface Obligation {
  obligation_id?: string;
  risk_level?: string;
  designed?: boolean;
  automated?: boolean;
  verified?: boolean;
  case_ids?: string[];
  code_artifacts?: string[];
  execution_evidence?: string[];
  disposition?: string;
}

interface RiskBucket {
  total?: number;
  verified?: number;
}

interface CoverageSummary {
  total?: number;
  designed?: number;
  automated?: number;
  verified?: number;
  by_risk?: Record<string, RiskBucket>;
}

interface AutomationCoverageIr {
  artifact_type?: string;
  obligations?: Obligation[];
  summary?: CoverageSummary;
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 ||
      error.code === 'not_found' ||
      error.code === 'artifact_not_found')
  );
}

function countValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function percentText(rate: unknown): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    return '—';
  }
  return `${Math.round(rate * 1000) / 10}%`;
}

function isHighRiskUnverified(obligation: Obligation): boolean {
  const risk = (obligation.risk_level ?? '').toUpperCase();
  const disposition = (obligation.disposition ?? '').toLowerCase();
  return (
    (risk === 'HIGH' || risk === 'CRITICAL') &&
    !obligation.verified &&
    disposition !== 'not_applicable' &&
    disposition !== 'waived'
  );
}

function dispositionTone(disposition: string | undefined): BadgeTone {
  switch ((disposition ?? '').toLowerCase()) {
    case 'covered':
      return 'success';
    case 'point_covered':
      return 'accent';
    case 'pending':
      return 'warning';
    default:
      return 'neutral';
  }
}

function BoolBadge({ value }: { value: boolean | undefined }) {
  return value ? (
    <Badge tone="success">✓</Badge>
  ) : (
    <Badge tone="neutral">—</Badge>
  );
}

function TokenList({ values }: { values: string[] }) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="break-all font-mono text-xs">
      {values.map((value, index) => (
        <Fragment key={`${value}-${index}`}>
          {index > 0 ? '、' : ''}
          <span>{value}</span>
        </Fragment>
      ))}
    </span>
  );
}

function SummaryTiles({
  entries,
}: {
  entries: { label: string; value: string }[];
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

function HeadCell({ children }: { children: ReactNode }) {
  return (
    <th
      scope="col"
      className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
    >
      {children}
    </th>
  );
}

function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto overflow-y-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
      <table aria-label={label} className="w-full text-[13px]">
        {children}
      </table>
    </div>
  );
}

export function AutomationCoverageView({
  projectId,
  runId,
}: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['automation-coverage', projectId, runId],
    queryFn: () =>
      getArtifact<AutomationCoverageIr>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载覆盖台账" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有三层覆盖台账"
          description="自动化覆盖台账产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '覆盖台账加载失败')}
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
        title="该运行还没有三层覆盖台账"
        description="自动化覆盖台账产物尚未生成。"
      />
    );
  }

  const obligations = Array.isArray(report.obligations)
    ? report.obligations
    : [];
  const summary = report.summary ?? {};
  const byRisk = summary.by_risk ?? {};
  const riskKeys = [
    ...RISK_ORDER,
    ...Object.keys(byRisk).filter(
      (key) => !(RISK_ORDER as readonly string[]).includes(key),
    ),
  ];
  const highRiskUnverified = obligations.filter(isHighRiskUnverified);
  const total =
    typeof summary.total === 'number' ? summary.total : obligations.length;

  return (
    <div className="space-y-4">
      {highRiskUnverified.length > 0 ? (
        <div
          role="alert"
          className="rounded-[18px] border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-5 py-4"
        >
          <h3 className="text-[13.5px] font-semibold text-[var(--danger)]">
            高风险义务未验证
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--text)]">
            以下高风险或严重风险覆盖义务尚未验证，需补充执行证据或申请豁免：
            {highRiskUnverified
              .map((obligation) => textOrDash(obligation.obligation_id))
              .join('、')}
          </p>
        </div>
      ) : null}

      <Card title="覆盖汇总">
        <SummaryTiles
          entries={[
            { label: '总数', value: String(total) },
            { label: '设计覆盖率', value: percentText(summary.designed) },
            { label: '自动化覆盖率', value: percentText(summary.automated) },
            { label: '验证覆盖率', value: percentText(summary.verified) },
          ]}
        />
      </Card>

      <Card title="按风险分布">
        <TableWrap label="按风险分布">
          <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
            <tr>
              <HeadCell>风险</HeadCell>
              <HeadCell>总数</HeadCell>
              <HeadCell>已验证</HeadCell>
            </tr>
          </thead>
          <tbody>
            {riskKeys.map((risk) => {
              const bucket = byRisk[risk] ?? {};
              return (
                <tr
                  key={risk}
                  data-risk={risk}
                  className="border-t border-[var(--border)] align-top transition-colors hover:bg-[var(--surface-2)]"
                >
                  <td className="px-4 py-3.5">
                    <span title={risk}>
                      <Badge tone={riskTone(risk)}>{riskText(risk)}</Badge>
                    </span>
                  </td>
                  <td className="px-4 py-3.5 font-mono">
                    {countValue(bucket.total)}
                  </td>
                  <td className="px-4 py-3.5 font-mono">
                    {countValue(bucket.verified)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      </Card>

      <Card title={`覆盖义务（${obligations.length}）`}>
        {obligations.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有覆盖义务。</p>
        ) : (
          <Paginated
            items={obligations}
            renderItems={(pageItems) => (
              <TableWrap label="覆盖义务">
                <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                  <tr>
                    <HeadCell>义务</HeadCell>
                    <HeadCell>风险</HeadCell>
                    <HeadCell>设计</HeadCell>
                    <HeadCell>自动化</HeadCell>
                    <HeadCell>验证</HeadCell>
                    <HeadCell>处置</HeadCell>
                    <HeadCell>用例</HeadCell>
                    <HeadCell>代码产物</HeadCell>
                    <HeadCell>执行证据</HeadCell>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((obligation, index) => {
                const highRisk = isHighRiskUnverified(obligation);
                const risk = obligation.risk_level;
                return (
                  <tr
                    key={`${obligation.obligation_id ?? 'obligation'}-${index}`}
                    data-obligation-id={obligation.obligation_id}
                    data-high-risk-unverified={highRisk ? 'true' : undefined}
                    className={[
                      'border-t border-[var(--border)] align-top transition-colors',
                      highRisk
                        ? 'bg-[var(--danger-soft)]'
                        : 'hover:bg-[var(--surface-2)]',
                    ].join(' ')}
                  >
                    <td className="px-4 py-3.5">
                      <span className="font-mono text-xs">
                        {textOrDash(obligation.obligation_id)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span title={risk}>
                        <Badge tone={riskTone(risk)}>{riskText(risk)}</Badge>
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <BoolBadge value={obligation.designed} />
                    </td>
                    <td className="px-4 py-3.5">
                      <BoolBadge value={obligation.automated} />
                    </td>
                    <td className="px-4 py-3.5">
                      <BoolBadge value={obligation.verified} />
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge tone={dispositionTone(obligation.disposition)}>
                        {textOrDash(obligation.disposition)}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5">
                      <TokenList
                        values={asStringArray(obligation.case_ids)}
                      />
                    </td>
                    <td className="px-4 py-3.5">
                      <TokenList
                        values={asStringArray(obligation.code_artifacts)}
                      />
                    </td>
                    <td className="px-4 py-3.5">
                      <TokenList
                        values={asStringArray(obligation.execution_evidence)}
                      />
                    </td>
                  </tr>
                );
              })}
                </tbody>
              </TableWrap>
            )}
          />
        )}
      </Card>
    </div>
  );
}
