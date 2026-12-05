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

const FILE = 'code-manifest.json';
const DEFAULT_KIND = 'test_code';

interface ManifestArtifact {
  path: string;
  kind?: string;
  language?: string;
  framework?: string;
  status?: string;
  content_hash?: string;
  source_case_ids?: string[];
  keyword_ids?: string[];
}

interface CodeManifest {
  artifact_type?: string;
  code_root?: string;
  artifacts?: ManifestArtifact[];
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === 'not_found')
  );
}

function artifactKind(artifact: ManifestArtifact): string {
  const kind = artifact.kind?.trim();
  return kind ? kind : DEFAULT_KIND;
}

function statusTone(status: string | undefined): BadgeTone {
  switch (status) {
    case 'scaffolded':
      return 'warning';
    case 'generated':
      return 'accent';
    case 'validated':
    case 'verified':
      return 'success';
    default:
      return 'neutral';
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

function HashValue({ value }: { value: string | null | undefined }) {
  if (typeof value !== 'string' || !value) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span
      className="inline-block max-w-[14rem] truncate align-bottom font-mono text-xs"
      title={value}
    >
      {value}
    </span>
  );
}

const ARTIFACT_COLUMNS: DataTableColumn<ManifestArtifact>[] = [
  {
    key: 'path',
    header: '路径',
    render: (artifact) => (
      <span className="break-all font-mono text-xs">
        {textOrDash(artifact.path)}
      </span>
    ),
  },
  {
    key: 'kind',
    header: '类型',
    render: (artifact) => (
      <Badge tone="neutral">{artifactKind(artifact)}</Badge>
    ),
  },
  {
    key: 'language',
    header: '语言 / 框架',
    render: (artifact) => (
      <span className="font-mono text-xs">
        {textOrDash(artifact.language)} / {textOrDash(artifact.framework)}
      </span>
    ),
  },
  {
    key: 'status',
    header: '状态',
    render: (artifact) => (
      <Badge tone={statusTone(artifact.status)}>
        {textOrDash(artifact.status)}
      </Badge>
    ),
  },
  {
    key: 'content_hash',
    header: '内容哈希',
    render: (artifact) => <HashValue value={artifact.content_hash} />,
  },
  {
    key: 'source_case_ids',
    header: '来源用例',
    render: (artifact) => (
      <BadgeList
        values={asStringArray(artifact.source_case_ids)}
        tone="accent"
      />
    ),
  },
  {
    key: 'keyword_ids',
    header: '关键字',
    render: (artifact) => (
      <BadgeList values={asStringArray(artifact.keyword_ids)} />
    ),
  },
];

function countBy(
  artifacts: ManifestArtifact[],
  pick: (artifact: ManifestArtifact) => string,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const artifact of artifacts) {
    const key = pick(artifact);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function CodeManifestView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['code-manifest', projectId, runId],
    queryFn: () => getArtifact<CodeManifest>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载代码清单" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有代码清单"
          description="代码清单产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '代码清单加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const manifest = query.data?.data;
  if (!manifest) {
    return (
      <EmptyState
        title="该运行还没有代码清单"
        description="代码清单产物尚未生成。"
      />
    );
  }

  const artifacts = Array.isArray(manifest.artifacts)
    ? manifest.artifacts
    : [];
  const statusCounts = countBy(
    artifacts,
    (artifact) => artifact.status?.trim() || 'unknown',
  );
  const kindCounts = countBy(artifacts, artifactKind);

  return (
    <div className="space-y-4">
      <Card title="代码清单">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Fact label="代码根目录">
            <span className="break-all font-mono text-xs">
              {textOrDash(manifest.code_root)}
            </span>
          </Fact>
          <Fact label="产物总数">
            <span className="font-mono text-lg font-semibold">
              {artifacts.length}
            </span>
          </Fact>
        </dl>
      </Card>

      <Card title="统计">
        <SummaryTiles
          entries={[
            ...[...statusCounts.entries()].map(([status, value]) => ({
              label: `状态 · ${status}`,
              value,
            })),
            ...[...kindCounts.entries()].map(([kind, value]) => ({
              label: `类型 · ${kind}`,
              value,
            })),
          ]}
        />
      </Card>

      <Card title={`产物（${artifacts.length}）`}>
        <DataTable
          columns={ARTIFACT_COLUMNS}
          rows={artifacts}
          getKey={(artifact) => artifact.path}
          empty={
            <p className="text-sm text-[var(--text-muted)]">没有代码产物。</p>
          }
        />
      </Card>
    </div>
  );
}
