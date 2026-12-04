import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getCapabilities } from '../../api/endpoints';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { PipelineCard } from './PipelineCard';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载能力信息失败';
}

export function GuidePage() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['capabilities'],
    queryFn: getCapabilities,
  });

  return (
    <div>
      <PageHeader
        title="指引"
        description="了解 ATD 验收测试设计流水线的阶段、门禁与代理分工。"
      />

      {isPending ? <Spinner /> : null}

      {error ? (
        <ErrorState message={errorMessage(error)} retry={() => void refetch()} />
      ) : null}

      {data ? (
        data.pipelines.length === 0 ? (
          <EmptyState
            title="暂无可用流水线"
            description="后端未返回任何流水线定义，请检查编排配置。"
          />
        ) : (
          <div className="flex flex-col gap-4">
            {data.pipelines.map((pipeline) => (
              <PipelineCard key={pipeline.id} pipeline={pipeline} />
            ))}

            <nav
              aria-label="快捷入口"
              className="grid grid-cols-1 gap-3 sm:grid-cols-3"
            >
              <Link
                to="/agents"
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm transition-colors hover:bg-[var(--surface-muted)]"
              >
                <span className="font-medium">代理</span>
                <span className="ml-2 text-[var(--text-muted)]">
                  {data.agents.length} 个
                </span>
              </Link>
              <Link
                to="/skills"
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm transition-colors hover:bg-[var(--surface-muted)]"
              >
                <span className="font-medium">技能</span>
                <span className="ml-2 text-[var(--text-muted)]">
                  {data.skills.length} 个
                </span>
              </Link>
              <Link
                to="/rules"
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm transition-colors hover:bg-[var(--surface-muted)]"
              >
                <span className="font-medium">规则</span>
                <span className="ml-2 text-[var(--text-muted)]">
                  {data.rulesSummary.total} 条
                </span>
              </Link>
            </nav>
          </div>
        )
      ) : null}
    </div>
  );
}
