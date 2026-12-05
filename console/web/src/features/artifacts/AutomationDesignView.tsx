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

const FILE = 'automation-design-ir.json';

interface InterfaceRef {
  method?: string;
  path?: string;
  operation_id?: string;
}

interface DesignCapability {
  capability_id: string;
  kind?: string;
  name?: string;
  implementation_status?: string;
  legacy_id?: string;
  interface_refs?: InterfaceRef[];
  keyword_ref?: string | null;
  case_ids?: string[];
}

interface DesignBinding {
  case_id: string;
  section?: string;
  step_index?: number;
  capability_ids?: string[];
}

interface CaseDisposition {
  case_id: string;
  disposition?: string;
  reason?: string;
}

interface UnresolvedItem {
  case_id: string;
  reason?: string;
  detail?: string;
}

interface AutomationDesignIr {
  artifact_type?: string;
  capabilities?: DesignCapability[];
  bindings?: DesignBinding[];
  case_dispositions?: CaseDisposition[];
  unresolved?: UnresolvedItem[];
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === 'not_found')
  );
}

function implementationTone(status: string | undefined): BadgeTone {
  switch (status) {
    case 'available':
      return 'success';
    case 'to_wrap':
      return 'accent';
    case 'to_develop':
      return 'warning';
    case 'needs_product_support':
      return 'danger';
    default:
      return 'neutral';
  }
}

function dispositionTone(disposition: string | undefined): BadgeTone {
  switch (disposition) {
    case 'auto':
      return 'success';
    case 'manual':
      return 'warning';
    case 'not_applicable':
      return 'neutral';
    default:
      return 'neutral';
  }
}

function interfaceRefLabel(ref: InterfaceRef): string {
  const operation = ref.operation_id?.trim();
  if (operation) {
    return operation;
  }
  const method = ref.method?.trim();
  const path = ref.path?.trim();
  if (method && path) {
    return `${method} ${path}`;
  }
  return method || path || '—';
}

function InterfaceRefs({ refs }: { refs?: InterfaceRef[] }) {
  const list = Array.isArray(refs) ? refs : [];
  if (list.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <ul className="space-y-0.5">
      {list.map((ref, index) => (
        <li
          key={`${interfaceRefLabel(ref)}-${index}`}
          className="break-all font-mono text-xs"
        >
          {interfaceRefLabel(ref)}
        </li>
      ))}
    </ul>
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

const CAPABILITY_COLUMNS: DataTableColumn<DesignCapability>[] = [
  {
    key: 'capability_id',
    header: '能力 ID',
    render: (capability) => (
      <span className="font-mono text-xs">
        {textOrDash(capability.capability_id)}
      </span>
    ),
  },
  {
    key: 'kind',
    header: '类型',
    render: (capability) => (
      <Badge tone="neutral">{textOrDash(capability.kind)}</Badge>
    ),
  },
  {
    key: 'name',
    header: '名称',
    render: (capability) => textOrDash(capability.name),
  },
  {
    key: 'implementation_status',
    header: '实现状态',
    render: (capability) => (
      <Badge tone={implementationTone(capability.implementation_status)}>
        {textOrDash(capability.implementation_status)}
      </Badge>
    ),
  },
  {
    key: 'legacy_id',
    header: '旧 ID',
    render: (capability) => (
      <span className="font-mono text-xs">
        {textOrDash(capability.legacy_id)}
      </span>
    ),
  },
  {
    key: 'interface_refs',
    header: '接口',
    render: (capability) => <InterfaceRefs refs={capability.interface_refs} />,
  },
  {
    key: 'keyword_ref',
    header: '关键字',
    render: (capability) =>
      capability.keyword_ref ? (
        <span className="font-mono text-xs">{capability.keyword_ref}</span>
      ) : (
        <span className="text-[var(--text-muted)]">—</span>
      ),
  },
  {
    key: 'case_ids',
    header: '用例',
    render: (capability) => (
      <BadgeList values={asStringArray(capability.case_ids)} tone="accent" />
    ),
  },
];

const BINDING_COLUMNS: DataTableColumn<DesignBinding>[] = [
  {
    key: 'case_id',
    header: '用例',
    render: (binding) => (
      <span className="font-mono text-xs">{textOrDash(binding.case_id)}</span>
    ),
  },
  {
    key: 'position',
    header: '位置',
    render: (binding) => (
      <span className="font-mono text-xs">
        {textOrDash(binding.section)} #
        {typeof binding.step_index === 'number' ? binding.step_index : '—'}
      </span>
    ),
  },
  {
    key: 'capability_ids',
    header: '能力',
    render: (binding) => (
      <BadgeList
        values={asStringArray(binding.capability_ids)}
        tone="accent"
      />
    ),
  },
];

const DISPOSITION_COLUMNS: DataTableColumn<CaseDisposition>[] = [
  {
    key: 'case_id',
    header: '用例',
    render: (entry) => (
      <span className="font-mono text-xs">{textOrDash(entry.case_id)}</span>
    ),
  },
  {
    key: 'disposition',
    header: '处置',
    render: (entry) => (
      <Badge tone={dispositionTone(entry.disposition)}>
        {textOrDash(entry.disposition)}
      </Badge>
    ),
  },
  {
    key: 'reason',
    header: '原因',
    render: (entry) => textOrDash(entry.reason),
  },
];

const UNRESOLVED_COLUMNS: DataTableColumn<UnresolvedItem>[] = [
  {
    key: 'case_id',
    header: '用例',
    render: (item) => (
      <span className="font-mono text-xs">{textOrDash(item.case_id)}</span>
    ),
  },
  {
    key: 'reason',
    header: '原因',
    render: (item) => textOrDash(item.reason),
  },
  {
    key: 'detail',
    header: '详情',
    render: (item) => textOrDash(item.detail),
  },
];

export function AutomationDesignView({
  projectId,
  runId,
}: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['automation-design-ir', projectId, runId],
    queryFn: () =>
      getArtifact<AutomationDesignIr>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载自动化设计" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有自动化设计"
          description="自动化设计产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '自动化设计加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const design = query.data?.data;
  if (!design) {
    return (
      <EmptyState
        title="该运行还没有自动化设计"
        description="自动化设计产物尚未生成。"
      />
    );
  }

  const capabilities = Array.isArray(design.capabilities)
    ? design.capabilities
    : [];
  const bindings = Array.isArray(design.bindings) ? design.bindings : [];
  const dispositions = Array.isArray(design.case_dispositions)
    ? design.case_dispositions
    : [];
  const unresolved = Array.isArray(design.unresolved)
    ? design.unresolved
    : [];

  return (
    <div className="space-y-4">
      {unresolved.length > 0 ? (
        <div
          role="alert"
          className="rounded-[18px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-5 py-4"
        >
          <h3 className="text-[13.5px] font-semibold text-[var(--warning)]">
            存在未解决项
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--text)]">
            自动化设计仍有 {unresolved.length} 个未解决项，相关用例可能无法自动生成。
          </p>
        </div>
      ) : null}

      <Card title={`能力（${capabilities.length}）`}>
        <DataTable
          columns={CAPABILITY_COLUMNS}
          rows={capabilities}
          getKey={(capability) => capability.capability_id}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有自动化能力。</p>
          }
        />
      </Card>

      <Card title={`用例绑定（${bindings.length}）`}>
        <DataTable
          columns={BINDING_COLUMNS}
          rows={bindings}
          getKey={(binding) =>
            `${binding.case_id}:${binding.section ?? ''}:${
              binding.step_index ?? ''
            }:${asStringArray(binding.capability_ids).join(',')}`
          }
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有用例绑定。</p>
          }
        />
      </Card>

      <Card title={`用例处置（${dispositions.length}）`}>
        <DataTable
          columns={DISPOSITION_COLUMNS}
          rows={dispositions}
          getKey={(entry) => entry.case_id}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有用例处置。</p>
          }
        />
      </Card>

      <Card title={`未解决项（${unresolved.length}）`}>
        <DataTable
          columns={UNRESOLVED_COLUMNS}
          rows={unresolved}
          getKey={(item) =>
            `${item.case_id}:${item.reason ?? ''}:${item.detail ?? ''}`
          }
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有未解决项。</p>
          }
        />
      </Card>
    </div>
  );
}
