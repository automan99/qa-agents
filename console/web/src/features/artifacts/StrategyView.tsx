import { useQuery } from '@tanstack/react-query';
import { getStrategy } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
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

function ListOrDash({ items }: { items: string[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-[var(--text-muted)]">—</p>;
  }
  return (
    <Paginated
      items={items}
      renderItems={(pageItems) => (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {pageItems.map((item, index) => (
            <li key={`${index}-${item}`}>{item}</li>
          ))}
        </ul>
      )}
    />
  );
}

export function StrategyView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['strategy', projectId, runId],
    queryFn: () => getStrategy(projectId, runId),
  });

  if (query.isPending) {
    return <Spinner label="加载策略" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '策略加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const strategy = query.data?.strategy;
  if (!strategy) {
    return (
      <EmptyState
        title="暂无策略"
        description="该运行尚未产出测试策略产物。"
      />
    );
  }

  const objectives = asStringArray(strategy.objectives);
  const dimensions = asStringArray(strategy.testDimensions);
  const scenarios = asStringArray(strategy.keyScenarios);
  const methods = Array.isArray(strategy.methods) ? strategy.methods : [];
  const inapplicable = Array.isArray(strategy.inapplicableMethods)
    ? strategy.inapplicableMethods
    : [];
  const pending = Array.isArray(strategy.pendingItems)
    ? strategy.pendingItems
    : [];
  const targets =
    strategy.coverageTargets && typeof strategy.coverageTargets === 'object'
      ? Object.entries(strategy.coverageTargets)
      : [];

  return (
    <div className="space-y-4">
      <Card
        title="测试目标"
        actions={
          <span className="flex items-center gap-1.5">
            <span className="text-xs text-[var(--text-muted)]">风险</span>
            <Badge tone={riskTone(strategy.riskLevel)}>
              {riskText(strategy.riskLevel)}
            </Badge>
          </span>
        }
      >
        <ListOrDash items={objectives} />
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-[var(--text-muted)]">测试维度：</span>
          {dimensions.length > 0 ? (
            dimensions.map((dimension) => (
              <Badge key={dimension} tone="neutral">
                {dimension}
              </Badge>
            ))
          ) : (
            <span className="text-xs text-[var(--text-muted)]">—</span>
          )}
        </div>
      </Card>

      <Card title="设计方法">
        {methods.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">—</p>
        ) : (
          <Paginated
            items={methods}
            renderItems={(pageItems) => (
              <ul className="space-y-3">
                {pageItems.map((method) => {
                  const risks = asStringArray(method.risksCovered);
                  return (
                    <li key={method.name}>
                      <span className="text-sm font-semibold">
                        {textOrDash(method.name)}
                      </span>
                      <p className="mt-1 text-sm text-[var(--text-muted)]">
                        {textOrDash(method.rationale)}
                      </p>
                      {risks.length > 0 ? (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {risks.map((risk) => (
                            <Badge key={risk} tone="warning">
                              {risk}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          />
        )}
      </Card>

      <Card title="关键场景">
        <ListOrDash items={scenarios} />
      </Card>

      <Card title="覆盖目标">
        {targets.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">—</p>
        ) : (
          <dl className="grid gap-2 sm:grid-cols-2">
            {targets.map(([key, value]) => (
              <div key={key} className="flex justify-between gap-3 text-sm">
                <dt className="text-[var(--text-muted)]">{key}</dt>
                <dd className="font-mono text-xs">{String(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </Card>

      {inapplicable.length > 0 || pending.length > 0 ? (
        <Card title="待定与不适用项">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
                不适用方法
              </p>
              <ListOrDash
                items={inapplicable.map((item) =>
                  typeof item === 'string' ? item : JSON.stringify(item),
                )}
              />
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
                待定项
              </p>
              <ListOrDash
                items={pending.map((item) =>
                  typeof item === 'string' ? item : JSON.stringify(item),
                )}
              />
            </div>
          </div>
        </Card>
      ) : null}

      <p className="text-xs text-[var(--text-muted)]">
        策略 ID：{textOrDash(strategy.strategyId)}
      </p>
    </div>
  );
}
