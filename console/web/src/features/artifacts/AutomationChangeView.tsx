import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { getArtifact } from '../../api/endpoints';
import { Card } from '../../ui/Card';
import { DataTable } from '../../ui/DataTable';
import type { DataTableColumn } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage, asStringArray, textOrDash } from './format';
import type { ArtifactViewProps } from './RequirementsView';

const CHANGE_FILE = 'automation-change-set.json';
const INCREMENTAL_FILE = 'automation-plan-incremental-ir.json';

interface UnaffectedCode {
  path: string;
  content_hash?: string | null;
  baseline_content_hash?: string | null;
}

interface ChangeCases {
  added?: string[];
  removed?: string[];
  changed?: string[];
  unchanged?: string[];
}

interface ChangeCode {
  affected?: string[];
  removed?: string[];
  unaffected?: UnaffectedCode[];
}

interface ChangeSummary {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  affected_code: number;
  removed_code: number;
  unaffected_code: number;
}

interface AutomationChangeSet {
  artifact_type?: string;
  cases?: ChangeCases;
  code?: ChangeCode;
  warnings?: string[];
  summary?: Partial<ChangeSummary>;
}

interface IncrementalSummary {
  affected_cases: number;
  preserved_cases: number;
  removed_code: number;
  affected_code: number;
}

interface AutomationIncrementalPlan {
  artifact_type?: string;
  affected_case_ids?: string[];
  summary?: Partial<IncrementalSummary>;
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === 'not_found')
  );
}

function count(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function SummaryTiles({
  entries,
}: {
  entries: { label: string; value: number }[];
}) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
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

function PathList({ values }: { values: string[] }) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <ul className="space-y-1">
      {values.map((value) => (
        <li key={value} className="break-all font-mono text-xs">
          {value}
        </li>
      ))}
    </ul>
  );
}

function CaseSection({ label, values }: { label: string; values: string[] }) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
        {label}（{values.length}）
      </h3>
      <PathList values={values} />
    </div>
  );
}

function HashValue({ value }: { value: string | null | undefined }) {
  if (typeof value !== 'string' || !value) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span
      className="inline-block max-w-[16rem] truncate align-bottom font-mono text-xs"
      title={value}
    >
      {value}
    </span>
  );
}

const UNAFFECTED_COLUMNS: DataTableColumn<UnaffectedCode>[] = [
  {
    key: 'path',
    header: '路径',
    render: (entry) => (
      <span className="break-all font-mono text-xs">
        {textOrDash(entry.path)}
      </span>
    ),
  },
  {
    key: 'content_hash',
    header: '内容哈希',
    render: (entry) => <HashValue value={entry.content_hash} />,
  },
  {
    key: 'baseline_content_hash',
    header: '基线内容哈希',
    render: (entry) => <HashValue value={entry.baseline_content_hash} />,
  },
];

export function AutomationChangeView({ projectId, runId }: ArtifactViewProps) {
  const changeQuery = useQuery({
    queryKey: ['automation-change-set', projectId, runId],
    queryFn: () =>
      getArtifact<AutomationChangeSet>(projectId, runId, CHANGE_FILE),
    retry: false,
  });
  const hasChangeSet = Boolean(changeQuery.data?.data);
  const incrementalQuery = useQuery({
    queryKey: ['automation-plan-incremental-ir', projectId, runId],
    queryFn: () =>
      getArtifact<AutomationIncrementalPlan>(
        projectId,
        runId,
        INCREMENTAL_FILE,
      ),
    enabled: hasChangeSet,
    retry: false,
  });

  if (changeQuery.isPending) {
    return <Spinner label="加载自动化变更集" />;
  }
  if (changeQuery.isError) {
    if (isNotFound(changeQuery.error)) {
      return (
        <EmptyState
          title="该运行还没有自动化变更集"
          description="自动化变更集产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(changeQuery.error, '自动化变更集加载失败')}
        retry={() => {
          void changeQuery.refetch();
        }}
      />
    );
  }

  const changeSet = changeQuery.data?.data;
  if (!changeSet) {
    return (
      <EmptyState
        title="该运行还没有自动化变更集"
        description="自动化变更集产物尚未生成。"
      />
    );
  }

  const summary = changeSet.summary ?? {};
  const cases = changeSet.cases ?? {};
  const code = changeSet.code ?? {};
  const warnings = asStringArray(changeSet.warnings);
  const unaffected = Array.isArray(code.unaffected) ? code.unaffected : [];
  const incremental = incrementalQuery.data?.data;
  const incrementalSummary = incremental?.summary ?? {};

  return (
    <div className="space-y-4">
      <Card title="变更汇总">
        <SummaryTiles
          entries={[
            { label: '新增用例数', value: count(summary.added) },
            { label: '移除用例数', value: count(summary.removed) },
            { label: '变更用例数', value: count(summary.changed) },
            { label: '未变用例数', value: count(summary.unchanged) },
            { label: '受影响代码数', value: count(summary.affected_code) },
            { label: '移除代码数', value: count(summary.removed_code) },
            {
              label: '未受影响代码数',
              value: count(summary.unaffected_code),
            },
          ]}
        />
      </Card>

      <Card title="用例变更">
        <div className="grid gap-4 sm:grid-cols-2">
          <CaseSection
            label="新增用例"
            values={asStringArray(cases.added)}
          />
          <CaseSection
            label="移除用例"
            values={asStringArray(cases.removed)}
          />
          <CaseSection
            label="变更用例"
            values={asStringArray(cases.changed)}
          />
          <CaseSection
            label="未变用例"
            values={asStringArray(cases.unchanged)}
          />
        </div>
      </Card>

      <Card title="代码变更">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <h3 className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
              受影响代码路径（{asStringArray(code.affected).length}）
            </h3>
            <PathList values={asStringArray(code.affected)} />
          </div>
          <div>
            <h3 className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
              移除代码路径（{asStringArray(code.removed).length}）
            </h3>
            <PathList values={asStringArray(code.removed)} />
          </div>
        </div>
        <div className="mt-4">
          <h3 className="mb-2 text-xs font-semibold text-[var(--text-muted)]">
            未受影响代码（{unaffected.length}）
          </h3>
          <DataTable
            columns={UNAFFECTED_COLUMNS}
            rows={unaffected}
            getKey={(entry) => entry.path}
            empty={
              <p className="text-sm text-[var(--text-muted)]">
                没有未受影响代码。
              </p>
            }
          />
        </div>
      </Card>

      <Card title="警告">
        {warnings.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有警告。</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {warnings.map((warning) => (
              <li key={warning} className="break-all">
                {warning}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {incremental ? (
        <Card title="增量计划">
          <SummaryTiles
            entries={[
              {
                label: '受影响用例',
                value: count(incrementalSummary.affected_cases),
              },
              {
                label: '保留用例',
                value: count(incrementalSummary.preserved_cases),
              },
              {
                label: '移除代码',
                value: count(incrementalSummary.removed_code),
              },
              {
                label: '受影响代码',
                value: count(incrementalSummary.affected_code),
              },
            ]}
          />
          <div className="mt-4">
            <h3 className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
              受影响用例 ID（
              {asStringArray(incremental.affected_case_ids).length}）
            </h3>
            <PathList values={asStringArray(incremental.affected_case_ids)} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
