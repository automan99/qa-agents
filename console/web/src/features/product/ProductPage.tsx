import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { getProductCases, getProductOverview } from '../../api/endpoints';
import type { ProductCaseSummary } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { Tabs } from '../../ui/Tabs';
import { copyText } from './copy';
import { ProductCaseDetail } from './ProductCaseDetail';
import { ProductCaseList } from './ProductCaseList';
import { ProductCaseTree } from './ProductCaseTree';
import { buildProductTree, type ProductTreeNode } from './tree';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载产品数据失败';
}

function modulePathFromNode(node: ProductTreeNode): string | null {
  if (!node.id.startsWith('mod:') || node.requirementId === null) {
    return null;
  }
  const prefix = `mod:${node.requirementId}/`;
  return node.id.startsWith(prefix) ? node.id.slice(prefix.length) : null;
}

function requirementForFile(file: string, casesDir: string): string {
  const prefix = `${casesDir}/`;
  const rest = file.startsWith(prefix) ? file.slice(prefix.length) : file;
  return rest.split('/').slice(0, -1).join('/');
}

export function ProductPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'health' ? 'health' : 'cases';
  const requirement = params.get('req') ?? undefined;
  const modulePath = params.get('mod') ?? undefined;
  const selectedCase = params.get('case');

  const overviewQuery = useQuery({
    queryKey: ['product-overview'],
    queryFn: getProductOverview,
  });
  const overview = overviewQuery.data;

  const casesQuery = useQuery({
    queryKey: ['product-cases', requirement ?? 'all'],
    queryFn: () => getProductCases(requirement),
    enabled: Boolean(
      overview && overview.requirements.length > 0 && tab === 'cases',
    ),
  });

  const tree = useMemo(() => {
    if (!overview) {
      return null;
    }
    return buildProductTree(
      overview.requirements,
      casesQuery.data?.items ?? [],
      overview.productDirs.cases,
    );
  }, [overview, casesQuery.data]);

  const visibleCases = useMemo((): ProductCaseSummary[] => {
    const items = casesQuery.data?.items ?? [];
    if (modulePath === undefined) {
      return items;
    }
    return items.filter(
      (item) =>
        item.modulePath === modulePath ||
        item.modulePath.startsWith(`${modulePath}/`),
    );
  }, [casesQuery.data, modulePath]);

  const selectedSummary =
    selectedCase === null
      ? null
      : (visibleCases.find((item) => item.id === selectedCase) ??
        casesQuery.data?.items.find((item) => item.id === selectedCase) ??
        null);

  function update(next: Record<string, string | undefined>) {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) {
        merged.delete(key);
      } else {
        merged.set(key, value);
      }
    }
    setParams(merged, { replace: true });
  }

  function selectNode(node: ProductTreeNode) {
    if (node.requirementId !== null) {
      const moduleId = modulePathFromNode(node);
      update({
        tab: 'cases',
        req: node.requirementId,
        mod: moduleId ?? undefined,
        case: undefined,
      });
    } else {
      update({ tab: 'cases', req: undefined, mod: undefined, case: undefined });
    }
  }

  function openCase(item: ProductCaseSummary) {
    update({
      tab: 'cases',
      req: requirement,
      mod: modulePath,
      case: item.id,
    });
  }

  if (overviewQuery.isPending) {
    return <Spinner label="加载产品" />;
  }
  if (overviewQuery.isError) {
    return (
      <ErrorState
        message={errorMessage(overviewQuery.error)}
        retry={() => {
          void overviewQuery.refetch();
        }}
      />
    );
  }
  if (!overview) {
    return <EmptyState title="产品数据不可用" />;
  }

  const selectedId =
    modulePath !== undefined && requirement !== undefined
      ? `mod:${requirement}/${modulePath}`
      : requirement !== undefined
        ? `req:${requirement}`
        : 'root';

  return (
    <div className="min-w-0">
      <PageHeader
        title="产品"
        description="仓库根目录是合入后的产品当前态。默认按仓库用例结构浏览；文本用例与 pytest 脚本可随时切换。"
        actions={
          <>
            <Badge tone={overview.gitAvailable ? 'success' : 'warning'}>
              {overview.branch ?? 'git 不可用'}
            </Badge>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void copyText(overview.productRoot);
              }}
            >
              复制仓库路径
            </Button>
          </>
        }
      />

      <Tabs
        tabs={[
          { id: 'cases', label: '用例' },
          { id: 'health', label: '需求健康' },
        ]}
        value={tab}
        onChange={(id) => update({ tab: id })}
      />

      <div className="mt-4 min-w-0">
        {tab === 'health' ? (
          <EmptyState
            title="需求健康即将上线"
            description="下一步接入需求健康视图。"
          />
        ) : overview.requirements.length === 0 ? (
          <EmptyState
            title="产品根没有可浏览的正式产物"
            description={`产品根：${overview.productRoot}。请确认存在 ${overview.productDirs.cases}/、${overview.productDirs.specs}/、${overview.productDirs.keywords}/、${overview.productDirs.resources}/。`}
          />
        ) : (
          <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
            <Card title={`${overview.productDirs.cases}/`}>
              {tree ? (
                <ProductCaseTree
                  nodes={[tree]}
                  selectedId={selectedId}
                  onSelect={selectNode}
                />
              ) : null}
            </Card>
            <Card>
              {selectedCase !== null ? (
                casesQuery.isPending ? (
                  <Spinner label="加载用例" />
                ) : selectedSummary === null ? (
                  <EmptyState
                    title="用例不存在"
                    description="请返回列表重新选择。"
                  />
                ) : (
                  <ProductCaseDetail
                    requirement={requirementForFile(
                      selectedSummary.file,
                      overview.productDirs.cases,
                    )}
                    summary={selectedSummary}
                    onBack={() => update({ case: undefined })}
                  />
                )
              ) : casesQuery.isPending ? (
                <Spinner label="加载用例" />
              ) : casesQuery.isError ? (
                <ErrorState
                  message={errorMessage(casesQuery.error)}
                  retry={() => {
                    void casesQuery.refetch();
                  }}
                />
              ) : (
                <ProductCaseList cases={visibleCases} onOpen={openCase} />
              )}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
