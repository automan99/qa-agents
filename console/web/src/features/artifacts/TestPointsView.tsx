import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getTestPoints } from '../../api/endpoints';
import type { TestPointView, TreeNode } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import type { DataTableColumn } from '../../ui/DataTable';
import { Drawer } from '../../ui/Drawer';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { ArtifactFilters } from './ArtifactFilters';
import type { FilterGroup } from './ArtifactFilters';
import { TreeView } from './TreeView';
import { collectLeafIds } from './useTree';
import {
  apiErrorMessage,
  asStringArray,
  priorityTone,
  refText,
  riskText,
  riskTone,
  textOrDash,
} from './format';
import type { ArtifactViewProps } from './RequirementsView';

function unique(values: string[]): string[] {
  return Array.from(
    new Set(values.filter((value) => value.trim().length > 0)),
  );
}

function ChipList({ values }: { values: string[] }) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {values.map((value) => (
        <Badge key={value} tone="neutral">
          {value}
        </Badge>
      ))}
    </span>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
        {label}
      </p>
      <div>{children}</div>
    </div>
  );
}

function TestPointDetail({ point }: { point: TestPointView }) {
  const requirements = asStringArray(point.requirementIds);
  const rules = asStringArray(point.ruleIds);
  const methods = asStringArray(point.designMethods);
  const dimensions = asStringArray(point.coverageDimensions);
  const sources = Array.isArray(point.sourceRefs) ? point.sourceRefs : [];

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="text-base font-semibold">
          {textOrDash(point.title)}
        </h3>
        <p className="mt-1 font-mono text-xs text-[var(--text-muted)]">
          {textOrDash(point.id)}
        </p>
        <p className="text-xs text-[var(--text-muted)]">
          模块：{textOrDash(point.module)} · 分类：
          {textOrDash(point.category)}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={priorityTone(point.priority)}>
          {textOrDash(point.priority)}
        </Badge>
        <Badge tone={riskTone(point.riskLevel)}>
          {riskText(point.riskLevel)}
        </Badge>
        <Badge tone="neutral">{textOrDash(point.status)}</Badge>
      </div>

      <DetailRow label="预期结果摘要">
        <span>{textOrDash(point.expectedSummary)}</span>
      </DetailRow>
      <DetailRow label="关联接口">
        <span>{refText(point.interfaceRefs)}</span>
      </DetailRow>
      <DetailRow label="覆盖维度">
        <ChipList values={dimensions} />
      </DetailRow>
      <DetailRow label="关联需求">
        <ChipList values={requirements} />
      </DetailRow>
      <DetailRow label="关联规则">
        <ChipList values={rules} />
      </DetailRow>
      <DetailRow label="设计方法">
        <ChipList values={methods} />
      </DetailRow>
      <DetailRow label="来源">
        {sources.length === 0 ? (
          <span className="text-[var(--text-muted)]">—</span>
        ) : (
          <ul className="space-y-1">
            {sources.map((source, index) => (
              <li key={index}>
                <code className="break-all text-xs">
                  {JSON.stringify(source)}
                </code>
              </li>
            ))}
          </ul>
        )}
      </DetailRow>
    </div>
  );
}

export function TestPointsView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['test-points', projectId, runId],
    queryFn: () => getTestPoints(projectId, runId),
  });
  const [filters, setFilters] = useState<Record<string, string | undefined>>(
    {},
  );
  const [selectedPoint, setSelectedPoint] = useState<TestPointView | null>(
    null,
  );
  const [showTree, setShowTree] = useState(false);
  const [selectedNode, setSelectedNode] = useState<TreeNode | null>(null);

  const items = query.data?.items ?? [];
  const selectedLeafIds = useMemo(
    () => (selectedNode ? new Set(collectLeafIds(selectedNode)) : null),
    [selectedNode],
  );
  const categories = useMemo(
    () => unique(items.map((item) => item.category ?? '')),
    [items],
  );
  const riskLevels = useMemo(
    () => unique(items.map((item) => item.riskLevel ?? '')),
    [items],
  );

  if (query.isPending) {
    return <Spinner label="加载测试点" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '测试点加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        title="暂无测试点"
        description="该运行尚未产出测试点，或测试点清单为空。"
      />
    );
  }

  const groups: FilterGroup[] = [
    { key: 'category', label: '分类', options: categories },
    {
      key: 'risk',
      label: '风险',
      options: riskLevels,
      labels: Object.fromEntries(
        riskLevels.map((level) => [level, riskText(level)]),
      ),
    },
  ];

  const filtered = items.filter(
    (point) =>
      (!filters.category || point.category === filters.category) &&
      (!filters.risk || point.riskLevel === filters.risk) &&
      (!selectedLeafIds || selectedLeafIds.has(point.id)),
  );

  const columns: DataTableColumn<TestPointView>[] = [
    {
      key: 'id',
      header: 'ID',
      render: (point) => (
        <span className="font-mono text-xs">{textOrDash(point.id)}</span>
      ),
    },
    {
      key: 'title',
      header: '测试点',
      render: (point) => textOrDash(point.title),
    },
    {
      key: 'priority',
      header: '优先级',
      render: (point) =>
        point.priority ? (
          <Badge tone={priorityTone(point.priority)}>{point.priority}</Badge>
        ) : (
          '—'
        ),
    },
    {
      key: 'coverage',
      header: '覆盖维度',
      render: (point) => {
        const dimensions = asStringArray(point.coverageDimensions);
        if (dimensions.length === 0) {
          return '—';
        }
        return (
          <span className="flex flex-wrap gap-1">
            {dimensions.map((dimension) => (
              <Badge key={dimension} tone="neutral">
                {dimension}
              </Badge>
            ))}
          </span>
        );
      },
    },
    {
      key: 'interface',
      header: '关联接口',
      render: (point) => (
        <span className="text-xs">{refText(point.interfaceRefs)}</span>
      ),
    },
    {
      key: 'expected',
      header: '预期结果摘要',
      render: (point) => textOrDash(point.expectedSummary),
    },
    {
      key: 'risk',
      header: '风险',
      render: (point) =>
        point.riskLevel ? (
          <Badge tone={riskTone(point.riskLevel)}>
            {riskText(point.riskLevel)}
          </Badge>
        ) : (
          <Badge tone="neutral">未评级</Badge>
        ),
    },
    {
      key: 'detail',
      header: '操作',
      render: (point) => (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`查看 ${point.id}`}
          onClick={() => setSelectedPoint(point)}
        >
          详情
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-[var(--text-muted)]">视图</span>
          <Button
            size="sm"
            variant={showTree ? 'ghost' : 'secondary'}
            aria-pressed={!showTree}
            onClick={() => {
              setShowTree(false);
              setSelectedNode(null);
            }}
          >
            平铺
          </Button>
          <Button
            size="sm"
            variant={showTree ? 'secondary' : 'ghost'}
            aria-pressed={showTree}
            onClick={() => setShowTree(true)}
          >
            树形
          </Button>
        </div>
        {selectedNode ? (
          <span className="text-xs text-[var(--text-muted)]">
            已选：{selectedNode.label}（{selectedLeafIds?.size ?? 0} 项）
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-3 lg:flex-row">
        {showTree ? (
          <div className="min-w-0 shrink-0 lg:w-72">
            <TreeView
              projectId={projectId}
              runId={runId}
              type="test_points"
              selectedId={selectedNode?.id}
              onSelect={setSelectedNode}
            />
          </div>
        ) : null}
        <div className="min-w-0 flex-1 space-y-3">
          <ArtifactFilters
            groups={groups}
            selected={filters}
            onSelect={(group, value) =>
              setFilters((current) => ({ ...current, [group]: value }))
            }
          />
          <DataTable<TestPointView>
            columns={columns}
            rows={filtered}
            getKey={(point) => point.id}
            resetKey={`${filters.category}|${filters.risk}|${
              selectedNode?.id ?? ''
            }`}
            empty={
              <EmptyState
                title="没有匹配的测试点"
                description="请调整筛选条件。"
              />
            }
          />
        </div>
      </div>

      <Drawer
        open={selectedPoint !== null}
        onClose={() => setSelectedPoint(null)}
        title={
          selectedPoint
            ? `测试点 ${selectedPoint.id}`
            : '测试点详情'
        }
      >
        {selectedPoint ? <TestPointDetail point={selectedPoint} /> : null}
      </Drawer>
    </div>
  );
}
