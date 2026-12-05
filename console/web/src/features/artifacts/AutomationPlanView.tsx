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
import { apiErrorMessage, asStringArray, textOrDash } from './format';
import type { ArtifactViewProps } from './RequirementsView';

const PLAN_FILE = 'automation-plan-ir.json';
const INCREMENTAL_FILE = 'automation-plan-incremental-ir.json';

interface PlanItem {
  case_id: string;
  code_artifact: string;
  scenes?: string[];
  env_type?: string;
  testbed?: string | null;
  shard_id?: string;
  keyword_ids?: string[];
}

interface PlanShard {
  shard_id: string;
  module: string;
  env_type?: string;
  case_ids?: string[];
}

interface AutomationPlanIr {
  artifact_type?: string;
  code_root?: string;
  target_root?: string | null;
  items?: PlanItem[];
  shards?: PlanShard[];
}

interface PreservedArtifact {
  case_id: string;
  code_artifact: string;
  content_hash: string;
}

interface IncrementalSummary {
  affected_cases?: number;
  preserved_cases?: number;
  removed_code?: number;
  affected_code?: number;
}

interface AutomationIncrementalPlan {
  artifact_type?: string;
  baseline_dir?: string;
  change_set?: string;
  code_root?: string;
  affected_case_ids?: string[];
  items?: PlanItem[];
  preserved?: PreservedArtifact[];
  removed_code?: string[];
  shards?: PlanShard[];
  summary?: IncrementalSummary;
}

interface ArtifactEnvelope<T> {
  key: string;
  artifactType: string;
  data: T;
}

type AutomationPlanArtifact = ArtifactEnvelope<
  AutomationPlanIr | AutomationIncrementalPlan
>;

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === 'not_found')
  );
}

async function fetchAutomationPlan(
  projectId: string,
  runId: string,
): Promise<AutomationPlanArtifact | null> {
  try {
    return await getArtifact<AutomationPlanIr>(
      projectId,
      runId,
      PLAN_FILE,
    );
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }

  try {
    return await getArtifact<AutomationIncrementalPlan>(
      projectId,
      runId,
      INCREMENTAL_FILE,
    );
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

function count(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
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

function BadgeList({
  values,
  tone = 'neutral',
}: {
  values: string[];
  tone?: BadgeTone;
}) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {values.map((value, index) => (
        <Badge key={`${value}-${index}`} tone={tone}>
          {value}
        </Badge>
      ))}
    </div>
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

const ITEM_COLUMNS: DataTableColumn<PlanItem>[] = [
  {
    key: 'case_id',
    header: '用例',
    render: (item) => (
      <span className="font-mono text-xs">{textOrDash(item.case_id)}</span>
    ),
  },
  {
    key: 'code_artifact',
    header: '代码产物',
    render: (item) => (
      <span className="break-all font-mono text-xs">
        {textOrDash(item.code_artifact)}
      </span>
    ),
  },
  {
    key: 'scenes',
    header: '场景',
    render: (item) => <BadgeList values={asStringArray(item.scenes)} />,
  },
  {
    key: 'env_type',
    header: '环境类型',
    render: (item) => textOrDash(item.env_type),
  },
  {
    key: 'testbed',
    header: '测试床',
    render: (item) => textOrDash(item.testbed),
  },
  {
    key: 'shard_id',
    header: '分片',
    render: (item) => (
      <span className="font-mono text-xs">{textOrDash(item.shard_id)}</span>
    ),
  },
  {
    key: 'keyword_ids',
    header: '关键字',
    render: (item) => (
      <BadgeList values={asStringArray(item.keyword_ids)} tone="accent" />
    ),
  },
];

const SHARD_COLUMNS: DataTableColumn<PlanShard>[] = [
  {
    key: 'shard_id',
    header: '分片',
    render: (shard) => (
      <span className="font-mono text-xs">{textOrDash(shard.shard_id)}</span>
    ),
  },
  {
    key: 'module',
    header: '模块',
    render: (shard) => (
      <span className="font-mono text-xs">{textOrDash(shard.module)}</span>
    ),
  },
  {
    key: 'env_type',
    header: '环境类型',
    render: (shard) => textOrDash(shard.env_type),
  },
  {
    key: 'case_ids',
    header: '用例',
    render: (shard) => <BadgeList values={asStringArray(shard.case_ids)} />,
  },
];

const PRESERVED_COLUMNS: DataTableColumn<PreservedArtifact>[] = [
  {
    key: 'case_id',
    header: '用例',
    render: (entry) => (
      <span className="font-mono text-xs">{textOrDash(entry.case_id)}</span>
    ),
  },
  {
    key: 'code_artifact',
    header: '代码产物',
    render: (entry) => (
      <span className="break-all font-mono text-xs">
        {textOrDash(entry.code_artifact)}
      </span>
    ),
  },
  {
    key: 'content_hash',
    header: '内容哈希',
    render: (entry) => <HashValue value={entry.content_hash} />,
  },
];

function FullPlanView({ plan }: { plan: AutomationPlanIr }) {
  const items = Array.isArray(plan.items) ? plan.items : [];
  const shards = Array.isArray(plan.shards) ? plan.shards : [];

  return (
    <div className="space-y-4">
      <Card title="计划概览">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Fact label="代码根目录">
            <span className="break-all font-mono text-xs">
              {textOrDash(plan.code_root)}
            </span>
          </Fact>
          <Fact label="目标根目录">
            {plan.target_root ? (
              <span className="break-all font-mono text-xs">
                {plan.target_root}
              </span>
            ) : (
              <span className="text-[var(--text-muted)]">—</span>
            )}
          </Fact>
        </dl>
        <div className="mt-4">
          <SummaryTiles
            entries={[
              { label: '计划项', value: items.length },
              { label: '分片', value: shards.length },
            ]}
          />
        </div>
      </Card>

      <Card title={`计划项（${items.length}）`}>
        <DataTable
          columns={ITEM_COLUMNS}
          rows={items}
          getKey={(item) => item.case_id}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有计划项。</p>
          }
        />
      </Card>

      <Card title={`分片（${shards.length}）`}>
        <DataTable
          columns={SHARD_COLUMNS}
          rows={shards}
          getKey={(shard) => shard.shard_id}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有分片。</p>
          }
        />
      </Card>
    </div>
  );
}

function IncrementalPlanView({ plan }: { plan: AutomationIncrementalPlan }) {
  const affected = asStringArray(plan.affected_case_ids);
  const items = Array.isArray(plan.items) ? plan.items : [];
  const preserved = Array.isArray(plan.preserved) ? plan.preserved : [];
  const removed = asStringArray(plan.removed_code);
  const summary = plan.summary ?? {};

  return (
    <div className="space-y-4">
      <Card title="增量计划概览">
        <SummaryTiles
          entries={[
            {
              label: '受影响用例',
              value: count(summary.affected_cases),
            },
            {
              label: '保留用例',
              value: count(summary.preserved_cases),
            },
            {
              label: '移除代码',
              value: count(summary.removed_code),
            },
            {
              label: '受影响代码',
              value: count(summary.affected_code),
            },
          ]}
        />
        <div className="mt-4">
          <h3 className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
            受影响用例 ID（{affected.length}）
          </h3>
          <BadgeList values={affected} tone="accent" />
        </div>
      </Card>

      <Card title={`受影响计划项（${items.length}）`}>
        <DataTable
          columns={ITEM_COLUMNS}
          rows={items}
          getKey={(item) => item.case_id}
          empty={
            <p className="text-sm text-[var(--text-muted)]">
              没有受影响的计划项。
            </p>
          }
        />
      </Card>

      <Card title={`保留代码（${preserved.length}）`}>
        <DataTable
          columns={PRESERVED_COLUMNS}
          rows={preserved}
          getKey={(entry) => entry.case_id}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有保留代码。</p>
          }
        />
      </Card>

      <Card title={`移除代码（${removed.length}）`}>
        <PathList values={removed} />
      </Card>
    </div>
  );
}

export function AutomationPlanView({
  projectId,
  runId,
}: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['automation-plan', projectId, runId],
    queryFn: () => fetchAutomationPlan(projectId, runId),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载自动化计划" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '自动化计划加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const artifact = query.data;
  if (!artifact) {
    return (
      <EmptyState
        title="该运行还没有自动化计划"
        description="自动化计划产物尚未生成。"
      />
    );
  }

  const data = artifact.data;
  if (data.artifact_type === 'automation_plan_incremental_ir') {
    return <IncrementalPlanView plan={data as AutomationIncrementalPlan} />;
  }
  return <FullPlanView plan={data as AutomationPlanIr} />;
}
