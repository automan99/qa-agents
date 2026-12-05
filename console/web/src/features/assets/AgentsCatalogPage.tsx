import { useQuery } from '@tanstack/react-query';
import { getCapabilities } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import { DataTable } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { readAgents } from './capabilities';
import type { AgentSummary } from './capabilities';

const COLUMNS = [
  {
    key: 'id',
    header: 'ID',
    render: (agent: AgentSummary) => (
      <span className="whitespace-nowrap font-mono text-[11px]">
        {agent.id}
      </span>
    ),
  },
  { key: 'name', header: '名称' },
  {
    key: 'role',
    header: '角色',
    render: (agent: AgentSummary) => (
      <span className="whitespace-nowrap text-[12.5px]">{agent.role}</span>
    ),
  },
  {
    key: 'skills',
    header: '技能',
    render: (agent: AgentSummary) =>
      agent.skills.length === 0 ? (
        <span className="text-[var(--text-muted)]">—</span>
      ) : (
        <span className="flex flex-wrap gap-1">
          {agent.skills.map((skill) => (
            <Badge key={skill} tone="neutral">
              {skill}
            </Badge>
          ))}
        </span>
      ),
  },
];

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载代理目录失败';
}

export function AgentsCatalogPage() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['capabilities'],
    queryFn: getCapabilities,
  });
  const agents = data ? readAgents(data.agents) : [];

  return (
    <div>
      <PageHeader
        title="代理目录"
        description="查看各阶段代理的 ID、角色与所需技能。"
      />

      {isPending ? <Spinner /> : null}

      {error ? (
        <ErrorState message={errorMessage(error)} retry={() => void refetch()} />
      ) : null}

      {data ? (
        agents.length === 0 ? (
          <EmptyState
            title="暂无代理"
            description="后端未返回任何代理配置。"
          />
        ) : (
          <DataTable
            columns={COLUMNS}
            rows={agents}
            getKey={(agent) => agent.id}
          />
        )
      ) : null}
    </div>
  );
}
