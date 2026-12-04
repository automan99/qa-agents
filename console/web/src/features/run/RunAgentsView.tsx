import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getAgents } from '../../api/endpoints';
import type { AgentView } from '../../api/types';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { AgentDrawer } from './AgentDrawer';
import { AgentsBoard } from './AgentsBoard';

export interface RunAgentsViewProps {
  projectId: string;
  runId: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '加载代理看板失败';
}

export function RunAgentsView({ projectId, runId }: RunAgentsViewProps) {
  const [selected, setSelected] = useState<AgentView | null>(null);
  const query = useQuery({
    queryKey: ['agents', projectId, runId],
    queryFn: () => getAgents(projectId, runId),
    enabled: Boolean(projectId && runId),
  });

  const agents = query.data?.items ?? [];

  return (
    <div className="grid gap-4">
      {query.isLoading ? (
        <Spinner label="加载代理看板" />
      ) : query.isError ? (
        <ErrorState
          message={errorMessage(query.error)}
          retry={() => {
            void query.refetch();
          }}
        />
      ) : (
        <Card
          title="代理看板"
          actions={
            <span className="text-xs text-[var(--text-muted)]">
              {agents.length} 个代理
            </span>
          }
        >
          {agents.length === 0 ? (
            <EmptyState
              title="暂无代理"
              description="本次运行尚未记录代理状态。"
            />
          ) : (
            <AgentsBoard agents={agents} onSelect={setSelected} />
          )}
        </Card>
      )}
      <AgentDrawer
        agent={selected}
        open={selected !== null}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}
