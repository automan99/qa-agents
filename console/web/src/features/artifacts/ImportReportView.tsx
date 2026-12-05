import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { getArtifact } from '../../api/endpoints';
import type {
  ImportFileEntry,
  ImportReportIr,
  LegacyMappingCase,
  LegacyMappingIr,
} from '../../api/types';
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

const REPORT_FILE = 'import-report-ir.json';
const MAPPING_FILE = 'legacy-mapping-ir.json';

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

function fileStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'mapped':
      return 'success';
    case 'defaulted':
      return 'accent';
    case 'unresolved':
      return 'danger';
    case 'ambiguous':
      return 'warning';
    default:
      return 'neutral';
  }
}

function ChipList({ values }: { values: string[] }) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {values.map((value, index) => (
        <Badge key={`${index}-${value}`} tone="neutral">
          {value}
        </Badge>
      ))}
    </span>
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

const FILE_COLUMNS: DataTableColumn<ImportFileEntry>[] = [
  {
    key: 'source_path',
    header: '源文件',
    render: (file) => (
      <span className="break-all font-mono text-xs">
        {textOrDash(file.source_path)}
      </span>
    ),
  },
  {
    key: 'case_id',
    header: '用例',
    render: (file) => (
      <span className="font-mono text-xs">{textOrDash(file.case_id)}</span>
    ),
  },
  {
    key: 'status',
    header: '状态',
    render: (file) => (
      <Badge tone={fileStatusTone(file.status)}>
        {textOrDash(file.status)}
      </Badge>
    ),
  },
  {
    key: 'unresolved_fields',
    header: '未解析字段',
    render: (file) => <ChipList values={asStringArray(file.unresolved_fields)} />,
  },
];

function LegacyMappingDetail({ mapping }: { mapping: LegacyMappingIr }) {
  const cases: LegacyMappingCase[] = Array.isArray(mapping.cases)
    ? mapping.cases
    : [];
  const summary = mapping.summary ?? {
    total_cases: 0,
    mapped: 0,
    partial: 0,
    unknown: 0,
  };

  return (
    <Card title="Legacy 映射明细">
      <SummaryTiles
        entries={[
          { label: '用例总数', value: summary.total_cases },
          { label: '已映射', value: summary.mapped },
          { label: '部分映射', value: summary.partial },
          { label: '未知', value: summary.unknown },
        ]}
      />

      <div className="mt-4 space-y-3">
        {cases.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有用例映射记录。</p>
        ) : (
          cases.map((item) => (
            <div
              key={item.case_id}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3"
            >
              <span className="font-mono text-xs text-[var(--text-muted)]">
                {textOrDash(item.case_id)}
              </span>
              <dl className="mt-2 grid gap-3 sm:grid-cols-3">
                <div>
                  <dt className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
                    已应用字段
                  </dt>
                  <dd>
                    <ChipList values={asStringArray(item.applied_fields)} />
                  </dd>
                </div>
                <div>
                  <dt className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
                    跳过字段
                  </dt>
                  <dd>
                    <ChipList values={asStringArray(item.skipped_fields)} />
                  </dd>
                </div>
                <div>
                  <dt className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
                    剩余未解析
                  </dt>
                  <dd>
                    <ChipList
                      values={asStringArray(item.remaining_unresolved)}
                    />
                  </dd>
                </div>
              </dl>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}

export function ImportReportView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['import-report', projectId, runId],
    queryFn: () => getArtifact<ImportReportIr>(projectId, runId, REPORT_FILE),
    retry: false,
  });
  const hasReport = Boolean(query.data?.data);
  const mappingQuery = useQuery({
    queryKey: ['legacy-mapping', projectId, runId],
    queryFn: () => getArtifact<LegacyMappingIr>(projectId, runId, MAPPING_FILE),
    enabled: hasReport,
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载导入报告" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有导入报告"
          description="用例导入报告产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '导入报告加载失败')}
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
        title="该运行还没有导入报告"
        description="用例导入报告产物尚未生成。"
      />
    );
  }

  const summary = report.summary ?? {
    total: 0,
    mapped: 0,
    defaulted: 0,
    unresolved: 0,
    ambiguous: 0,
    skipped: 0,
  };
  const unresolved = Array.isArray(report.unresolved)
    ? report.unresolved
    : [];
  const files = Array.isArray(report.files) ? report.files : [];
  const mappingRef = report.legacy_mapping;
  const publishEligible = Boolean(report.publish_eligible);
  const mapping = mappingQuery.data?.data;

  return (
    <div className="space-y-4">
      <Card
        title="用例导入"
        actions={
          <Badge tone={publishEligible ? 'success' : 'warning'}>
            {publishEligible ? '可发布' : '不可发布'}
          </Badge>
        }
      >
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="font-mono text-xs text-[var(--text-muted)]">
            {textOrDash(report.import_id)}
          </span>
          <Badge tone="neutral">{textOrDash(report.source_format)}</Badge>
        </div>
        <div className="mt-2 flex flex-wrap gap-3 text-xs text-[var(--text-muted)]">
          <span>来源：{textOrDash(report.source_root)}</span>
          <span>画像：{textOrDash(report.profile)}</span>
        </div>
        {mappingRef ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            Legacy 映射状态：{textOrDash(mappingRef.status)}
            {mappingRef.applied_at
              ? ` · 应用时间：${mappingRef.applied_at}`
              : ''}
          </p>
        ) : null}
      </Card>

      <Card title="导入汇总">
        <SummaryTiles
          entries={[
            { label: '总数', value: summary.total },
            { label: '已映射', value: summary.mapped },
            { label: '使用默认值', value: summary.defaulted },
            { label: '未解析', value: summary.unresolved },
            { label: '有歧义', value: summary.ambiguous },
            { label: '已跳过', value: summary.skipped },
          ]}
        />
      </Card>

      <Card title={`未解析项（${unresolved.length}）`}>
        {unresolved.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">无未解析项。</p>
        ) : (
          <ul className="space-y-2">
            {unresolved.map((entry, index) => (
              <li
                key={`${entry.case_id ?? 'unknown'}-${entry.field}-${index}`}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 text-sm"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs text-[var(--text-muted)]">
                    {textOrDash(entry.case_id)}
                  </span>
                  <Badge tone="danger">{textOrDash(entry.field)}</Badge>
                </div>
                <p className="mt-1 text-[var(--text-muted)]">
                  {textOrDash(entry.reason)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="文件明细">
        <DataTable
          columns={FILE_COLUMNS}
          rows={files}
          getKey={(file) => file.source_path}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有导入文件。</p>
          }
        />
      </Card>

      {mapping ? <LegacyMappingDetail mapping={mapping} /> : null}
    </div>
  );
}

export function LegacyMappingView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['legacy-mapping', projectId, runId],
    queryFn: () => getArtifact<LegacyMappingIr>(projectId, runId, MAPPING_FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载 Legacy 映射" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有 legacy-mapping-ir"
          description="Legacy 映射产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, 'Legacy 映射加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const mapping = query.data?.data;
  if (!mapping) {
    return (
      <EmptyState
        title="该运行还没有 legacy-mapping-ir"
        description="Legacy 映射产物尚未生成。"
      />
    );
  }

  return (
    <div className="space-y-4">
      <Card
        title="Legacy 映射"
        actions={
          <>
            <Badge tone={mapping.applied ? 'success' : 'warning'}>
              {mapping.applied ? '已应用' : '未应用'}
            </Badge>
            <Badge tone={mapping.publish_eligible ? 'success' : 'warning'}>
              {mapping.publish_eligible ? '可发布' : '不可发布'}
            </Badge>
          </>
        }
      >
        <span className="font-mono text-xs text-[var(--text-muted)]">
          {textOrDash(mapping.mapping_id)}
        </span>
        {mapping.mapping_file ? (
          <p className="mt-1 break-all text-xs text-[var(--text-muted)]">
            映射文件：{mapping.mapping_file}
          </p>
        ) : null}
      </Card>

      <LegacyMappingDetail mapping={mapping} />
    </div>
  );
}
